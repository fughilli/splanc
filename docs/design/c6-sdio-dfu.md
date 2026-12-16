# Reflashing the P4 board's ESP32-C6 without the GPIO9 bodge

Status: **the recommended mechanism (§1, ROM force-download) does not work on the C6.**
The forced path boots the ROM into `USB_BOOT`, which never starts the SDIO slave. Proven
by the ROM disassembly and on rig-5 board A, whose C6 is now unreachable over SDIO (§8).
Do not flash any image from this branch onto a factory P4 board. The way forward is the
owner's plan (§1.3), reworked in §9.

Today the P4 reflashes its C6 (`//firmware/p4/c6flash`, `p4-c6-split.md` §5.1) by holding
the C6's IO9 boot strap low while it pulses EN. That puts the C6 ROM into its download
mode, which listens on the SDIO slave. The P4 then uploads Espressif's flasher stub over
SDIO and writes the images. Holding IO9 needs a bodge wire from the C6's IO9 pad to P4
GPIO4. This design drops the wire.

The owner's goals are fixed:

- no bodge wire;
- the P4 can always put the C6 back into a mode where it can reflash it;
- a C6 app that is stuck can be recovered by power-cycling the C6 and catching it early
  in boot (the "grace window");
- the factory C6 firmware is replaced once, and every later update is bodge-free.

The mechanism was left open. This document compares two mechanisms and recommends one.

## 1. The cheaper mechanism: let C6 software force the ROM downloader

### 1.1 What the silicon offers

- **A register bit that forces download boot.** `LP_AON_SYS_CFG_REG` bit 30,
  `LP_AON_FORCE_DOWNLOAD_BOOT` (`soc/esp32c6/register/soc/lp_aon_reg.h` in the pinned
  IDF v5.5.4). It is in the always-on LP domain. A system reset or CPU reset keeps it.
  A chip reset clears it: EN pulsed low, power-on, brown-out. With the bit set, the ROM
  takes the download path at the next HP reset, whatever IO9 says. It is the C6
  counterpart of the `RTC_CNTL_FORCE_DOWNLOAD_BOOT` bit that IDF's USB console and
  arduino-esp32's "restart into the bootloader" use on the S2, S3 and C3.
- **An eFuse that can disable it.** `EFUSE_DIS_FORCE_DOWNLOAD` (BLK0 bit 12) turns the
  bit off. It is burned only when flash encryption is enabled in release mode, which no
  board of ours does.
- **The ROM downloader listens on SDIO.** The strap path already proves this on our
  boards: the bodge puts the C6 in "joint download" mode, and the P4 talks the ROM's SIP
  protocol over SDIO (bring-up 2026-11-11).
- **What still needs hardware proof.** Whether the downloader the *forced* path enters
  also listens on SDIO. No Espressif document says so either way. The strap and the bit
  feed the same boot-mode decision in the ROM, and the downloader is the same code, so
  this is expected. Section 8 records the measured result, and section 5.2 makes the
  migration safe even if the answer is no.

### 1.2 How the P4 asks for it

Once a C6 image of ours is running, three triggers lead to the same place: the bit is
set, the C6 resets into the ROM, and the existing c6flash SIP and stub path writes the
images. None of them needs the bodge.

| Trigger | When it's used | How it works |
| --- | --- | --- |
| **`LK_OP_DFU` link command** | the front end is up (normal update) | The P4 sends `LK_LINK{LK_OP_DFU}`. The front end sets the bit and resets. It advertises the command in its HELLO with the feature bit `LK_FE_DFU` |
| **SDIO D2 "virtual strap"** | the front end is stuck, or hangs before the link is up | The P4 holds SDIO D2 (C6 GPIO22) low while it pulses EN, and keeps it low for 1.5 s. The front end's earliest init (`ESP_SYSTEM_INIT_FN`, CORE stage, before FreeRTOS, Wi-Fi, BLE or any constructor of ours) reads GPIO22 with its pull-up on. If the pin stays low for 20 ms, it sets the bit and resets |
| **Rescue app** | the front end's image is invalid (a torn write, an erased slot) | The partition table gets a small `app/test` partition holding `c6_rescue`. The stock IDF bootloader boots `ota_0` (the front end). When that image fails validation, it falls back to the test app. The rescue app enters the ROM downloader at once |

Why D2: the C6's SDIO pins are fixed (CMD 18, CLK 19, D0..D3 20..23). They are not boot
straps, and the P4 can drive any of them as a plain GPIO when its SDMMC host is down.

- CLK can idle low, and CMD and D0 carry the card's own signalling. D2 only moves during
  data transfers, and it idles high: the P4's slot pull-ups and the board's pull-ups hold
  it there.
- A 512-byte block at 20 MHz holds a data line for about 50 µs. A reset in the middle of
  traffic can't hold D2 low for 20 ms. Only the P4's deliberate hold can.

### 1.3 Option B: the owner's plan, a C6 bootloader of our own

Replace the IDF second-stage bootloader with ours. Ours would:

1. wait 2 s at every boot for an SDIO command;
2. implement its own flashing protocol over SDIO, or force the ROM downloader as above;
3. then boot the app.

The ESP-provided bootloader would be asked once to DFU into ours.

### 1.4 Comparison

| | A: ROM force-download + rescue app + D2 strap (recommended) | B: our own second-stage bootloader |
| --- | --- | --- |
| New code on the C6 | about 60 lines in the front end, plus a few-KB rescue app. Both are ordinary IDF apps built by the existing rules | a bare-metal bootloader built from IDF bootloader sources (no Bazel rule for that exists here), plus an SDIO slave driver and a flash protocol in it |
| Flash protocol | the existing, hardware-proven c6flash SIP and stub path, unchanged | new: written, tested and kept in step on both sides |
| The bootloader at 0x0 | the stock IDF one, written once at migration and then never again (c6flash skips images whose MD5 already matches) | ours, and every fix to it is a bootloader rewrite: the one write that bricks a board if it tears |
| Boot cost for the lamp | one GPIO read, a few µs; 20 ms only while the P4 asserts the strap | 2 s at every C6 boot, unless it is gated on the same strap, which removes the reason for having it |
| Stuck-app recovery | P4: hold D2, pulse EN | P4: pulse EN, talk to the bootloader within 2 s |
| Bad-image recovery | the IDF bootloader falls back to the rescue app | ours would have to check the image too |
| Unrecoverable cases (bodge needed) | torn bootloader or partition-table write (at migration only); a broken rescue app *and* a broken front end at once; eFuse `DIS_FORCE_DOWNLOAD` | the same, plus any bug in our bootloader |

**Recommendation: A.** It meets every goal, and it adds no protocol: everything after
"the C6 is in its ROM downloader" is the path we already run. It keeps the
best-tested piece, the IDF bootloader, and stops rewriting it. The owner's grace window
survives as a window the P4 *opens* (the strap), so the C6 never waits for it. B costs
more and carries more brick risk, and it buys nothing A lacks. B remains a later step if
A's force-download ever proves unreliable: B's bootloader would check the same D2 strap.

## 2. Safety

**A bad front end:**

- *Its image is invalid* (a torn write, a bad CRC or SHA): the bootloader skips it and
  boots the rescue app. The rescue app enters the ROM downloader. The P4 sees no HELLO,
  reflashes, and checks every image by MD5.
- *It is valid but hangs or crash-loops:* the P4 sees no HELLO. With backoff, it holds
  the D2 strap and pulses EN. The front end's CORE-stage check runs before anything that
  could hang, so the C6 lands in the ROM downloader.
- *It runs but answers wrong* (another image): the P4 sends `LK_OP_DFU`, or uses the
  strap if the front end predates the command.

**Write order and atomicity.** Flash erase is not atomic, so c6flash orders and skips
writes to keep every moment bootable:

1. **Skip what is already there.** Before writing an image, c6flash asks the stub for
   the MD5 of that region. If it matches, the image is not written. In steady state only
   the front end's slot is ever written, so the bootloader and the partition table are
   written exactly once, at migration.
2. **Order the writes so each step leaves the board bootable.** The order is: rescue
   (test slot), front end (`ota_0`), otadata, partition table, bootloader.
   - A torn front-end write leaves a valid rescue app.
   - A torn rescue write leaves a valid front end.
   - A torn otadata write makes the IDF bootloader "try all partitions", which still
     boots the front end.

**Bootloader and partition-table updates are rare and verified.**

- They come only from a P4 release whose bundle carries a different bootloader. Today
  that is the arduino-esp32 prebuilt bootloader, pinned with the SDK.
- Each one is MD5-checked after writing.
- They are written last, so the window in which a board can be bricked is the roughly
  0.3 s erase and write of 0x0..0x5000.
- They can't be made atomic: the ROM reads exactly one bootloader at 0x0.

**What can still brick a board and needs the IO9 bodge, or the C6's UART pads plus IO9:**

- power lost during the bootloader write (only at migration, or after a bootloader
  change);
- power lost during the partition-table write (same occasions);
- a front end that hangs or crashes *before* its CORE-stage init runs, released
  together with a broken rescue app. Both must fail at once; CI boots both;
- the `DIS_FORCE_DOWNLOAD` eFuse burned (we never burn it);
- a C6 flash chip failure.

On the Waveshare P4 boards, the C6's UART0 and IO9 are reachable only on the 4-pad
array next to the C6 module (J2). The C6's USB pins are not routed to a connector. So a
bricked C6 needs a bodge or pogo pins on J2.

## 3. Boot-time cost for the lamp

The LEDs hang off the P4, and the P4 renders from its own flash with the link down
(`p4-c6-split.md` §4.5), so no C6 boot or reflash blanks the lamp. The C6's own boot
time is still worth keeping short, because Wi-Fi and wss come back later the longer it
takes.

- **Normal boot: one GPIO read, a few µs.** The check costs 20 ms only while D2 is low,
  which happens only when the P4 asks.
- **No fixed 2 s window anywhere.** The front end never waits.
- **The rescue app's 10 s window.** The rescue app waits for the strap only when it runs
  from an OTA slot. That happens only during the one-time migration from ESP-Hosted
  (§5). Under our own partition table it enters the downloader at once.
- **The P4 side.** A reflash parks the link: about 1.5 s of strap hold, then the
  transfer (about 30 s for the 1.8 MB front end at the stub's rate). Clients see the C6
  drop and come back, as after any C6 reboot. The P4 keeps rendering throughout.

The retry loop in `link_transport.cpp` used to pulse EN every 15 s forever. It now backs
off 5 s, 10 s, 20 s … 5 min, and it never reflashes more than once per backoff step.

## 4. Partition table for the P4 board's C6

`firmware/p4/c6flash/partitions_c6_frontend.csv` is huge_app with a rescue slot carved
out of the front of the app slot. nvs, otadata, spiffs and coredump keep their offsets,
so a C6 that is already on huge_app keeps its Wi-Fi credentials, name and TLS identity.

| Partition | Type | Offset | Size |
| --- | --- | --- | --- |
| nvs | data/nvs | 0x9000 | 20K |
| otadata | data/ota | 0xe000 | 8K |
| rescue | **app/test** | 0x10000 | 128K |
| app0 | app/ota_0 | 0x30000 | 2880K |
| spiffs | data/spiffs | 0x310000 | 896K |
| coredump | data/coredump | 0x3F0000 | 64K |

- **Why `test`, not `factory`.** With otadata erased, the IDF bootloader prefers a
  `factory` app. It boots a `test` app only as the last resort. The front end's OTA code
  (`ota_app.cpp`) also treats a `factory` app as "the loader". So `test` keeps the front
  end the default boot, and leaves its OTA behaviour exactly as on huge_app.
- **The bundle's otadata.** It is `boot_app0.bin`, which selects `ota_0`.
- **The layout test.** `//firmware/p4/c6flash:layout_test` checks that the front end
  fits with at least 64 KB to spare and the rescue app with at least 16 KB, and that the
  shared partitions match huge_app's offsets.

## 5. The one-time migration

### 5.1 Boards that already run our front end (the bodge fitted)

Nothing extra is needed. Their front end predates `LK_OP_DFU` and the strap check, so the
new P4 image falls back to the strap path. That path also drives the old IO9 bodge pin
(GPIO4) when the board config has one. The flash writes the new table, the rescue app
and the new front end. From then on the bodge is unused and can be removed.

### 5.2 Factory boards (ESP-Hosted on the C6, no bodge)

The C6 ships with Espressif's ESP-Hosted slave, which talks to the P4 over the same
SDIO bus. ESP-Hosted can update itself from its host: `esp_hosted_slave_ota_begin`,
`write`, `end` and `activate` write an image into its own OTA slot and boot it. The
pinned P4 SDK carries the ESP-Hosted host (v2.12.8, `esp32-hal-hosted.c` in
arduino-esp32 3.3.10). So the P4 can ask the factory firmware to install our rescue app:

1. **Detect.** The P4 resets the C6 and opens SDIO, and no HELLO arrives. A strap-path
   flash then fails to reach a ROM downloader. A factory C6 behaves exactly like this.
2. **Install the rescue app through ESP-Hosted.** `hostedInitWiFi()` connects to the
   slave and logs its version. The P4 streams the bundle's rescue image (the same bytes
   that go to the test slot) through the slave OTA, activates it and closes ESP-Hosted.
3. **Catch it in the strap window.** Running from an OTA slot, the rescue app waits up
   to 10 s for D2 low. The P4 holds the strap and pulses EN (the ordinary strap path),
   and the rescue app forces the ROM downloader.
4. **Flash everything.** c6flash writes the full bundle: rescue, front end, otadata,
   table, and the bootloader last. From then on the board is on §1.2's triggers.
5. **If the forced downloader does not answer on SDIO**, the board is put back as it
   came:
   - the P4 releases the strap and pulses EN;
   - the rescue app sees no strap within its window;
   - it selects the other app slot (the factory ESP-Hosted image) and restarts;
   - the P4 logs it and stops trying.

The factory ESP-Hosted bootloader and partition table are untouched until step 4.

**Brick windows during migration:**

- *Step 2 cannot brick.* ESP-Hosted writes its own inactive slot, and the old image
  stays bootable.
- *Step 4 can brick only in the bootloader or partition-table write* (§2). Each of those
  writes comes after the front end and the rescue app are written and verified.

## 6. Code

| Where | What |
| --- | --- |
| `firmware/c6dfu/` | `c6dfu.h`: `c6dfu_enter_rom_download()` and the strap read. `c6dfu_strap.h`: the debounce, a pure function with a host test. `c6dfu_boot_hook.cpp`: the front end's CORE-stage check. `rescue_main.cpp`: the rescue app |
| `firmware/p4/link/link_codec.h` | `LK_OP_DFU = 10`, `LK_FE_DFU = 1 << 1` |
| `firmware/player_app/frontend_link.cpp`, `relay_main.cpp` | the front end handles `LK_OP_DFU` and advertises `LK_FE_DFU` |
| `firmware/p4/c6flash/c6_flasher.*` | entry modes (`C6_ENTER_STRAP`, `C6_ENTER_COMMANDED`), an optional bodge pin (`boot = -1` when it isn't fitted), MD5 skip, ordered writes. `c6_migrate_hosted()` does §5.2 |
| `firmware/p4/c6flash/c6_bundle.py` | `--app` names the front end's offset. Images keep the command-line order |
| `firmware/player_app/link_transport.cpp` | the bring-up: command, then strap, then the ESP-Hosted migration, with backoff |
| `//firmware/p4/c6flash:esp32p4_c6migrate` | bring-up image: run the whole procedure once on the P4's serial console, then idle |

## 7. Recovering a stuck front end by hand

Only the bench image (`//firmware/p4/c6flash:esp32p4_c6migrate`) has console commands:
`C6 DFU`, `C6 MIGRATE`, `C6 BRINGUP`, `C6 RESET`, `C6 PROBE`, `C6 STUCK`, `C6 TEAR`. The
player has none.

## 8. Hardware results (rig-5, 2026-12-16)

Board A (P4 CH343 5CF7153559, no bodge) ran the bench image:

1. `C6 MIGRATE` against the factory C6. Its slave answered ESP-Hosted RPCs over SDIO but
   not the version request (`Req_GetCoprocessorFwVersion` timed out, so its version is
   unknown; it predates that RPC). OTA begin, write and end of the 285 KB rescue app all
   succeeded; `Req_OTAActivate` got no answer (the old slave boots the new image on end).
2. From then on nothing on the C6 answers SDIO card init: not ESP-Hosted, not the ROM.
   Checked with EN pulses, with the D2 strap held, with D2 driven high through the
   rescue app's window, and once a second for 60 s after a reset.

Why, from the C6 ROM (`esp32c6_rev0_rom.elf`, esp-rom-elfs 20260528, `main` at
0x400188d0): the ROM starts the SDIO slave (`sip_init_attach`) only for strap values
1 and 4 to 7 (GPIO9 low, GPIO8 high: "DOWNLOAD(USB/UART0/SDIO_...)"). The forced
download path presents strap 0 (`USB_BOOT`, "wait usb download": the banner rig-5's C6
devkits print after a USB-JTAG reset into download). That mode serves only the C6's own
USB-Serial-JTAG. So every route in this branch that ends in `c6dfu_enter_rom_download()`
(the link `LK_OP_DFU` command, the D2 boot check, the rescue app) parks the C6 where the P4
cannot reach it.

Board A's C6 now boots the rescue app, which ends in that state. Recovering it needs the
IO9 bodge (then the old strap path works), or the C6's own USB or UART0 (J2 pads on the
Waveshare board; whether its USB is routed anywhere is unverified). Board B is untouched:
factory P4 and factory C6.

## 9. The way forward: the owner's plan

The C6 has to run its own SDIO downloader, because the ROM's is reachable only through the
GPIO9 strap. Sketch:

- **Our own C6 second-stage bootloader** (IDF bootloader, our sdkconfig). It checks D2
  (GPIO22) at boot (IDF's `CONFIG_BOOTLOADER_APP_TEST` with a short hold time, or a
  custom hook) and a flag word in LP memory. Either one selects the flasher app; normal
  boots pay one pin read, so the lamp doesn't blip.
- **A flasher app in the test partition**: an IDF `sdio_slave` app that takes images
  from the P4 and writes flash. It replaces the ROM's SIP and stub on the P4 side.
- **The front end** takes the link DFU command, sets the flag and restarts.
- **Grace window for a stuck app**: the P4 holds D2 low and pulses EN; the bootloader
  boots the flasher.
- **Migration**: ESP-Hosted OTA installs the flasher app (proven above: the factory
  slave accepts an OTA). The flasher must then work standalone on the factory layout. It
  must accept the P4's bootloader, partition table and images over SDIO, and must never
  hand off to a mode the P4 can't reach. Rewriting the bootloader sectors stays the
  one window in which a power cut bricks the board.
