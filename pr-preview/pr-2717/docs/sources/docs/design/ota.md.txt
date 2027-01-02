# Firmware updates over the air (split loader + app)

(The Splanc MAX — a Raspberry Pi — updates through the same protocol, with the
**same signing keys** (this keyring), as whole NixOS systems it downloads itself:
[max-ota.md](max-ota.md). The signed board field keeps the two apart.)

Status: implemented (PR "OTA: split loader + app"). HITL results at the end.

A Splanc C6 player updates over Wi-Fi from the web app, the agent
(`update_firmware`) or the bridge. A small **loader** in the factory slot owns
updates and recovery. The **app** (the player) never writes an image itself. A new
app has to prove itself healthy before it is kept, and if it can't, the device
falls back to the loader, which stays on the network to take another image.
Existing devices need **one** USB flash to get the new layout, and it keeps their
Wi-Fi credentials, TLS identity and stored map.

## Constraints that set the design

**Flash is 4 MB.** All five C6 DUTs on the HITL rigs report `ESP32-C6FH4 (QFN32)`
with `Detected flash size: 4MB` (`esptool flash_id`, 2026-10-21: c6-003f08,
c6-123170, c6-2ce684, c6-117d10, c6-fa3304). The FH4 is the SuperMini's chip, with
4 MB of in-package flash. A DevKitC-1-N8 has 8 MB, but the design has to fit the
boards people actually use. The loader logs the size it reads from the chip at
boot (`esp_flash_get_size`, `[loader] boot … flash=4096K`).

**Measured image sizes** (`-c opt`, this branch):

| Image | Bytes | Notes |
|---|---|---|
| app (`esp32c6_netstack.bin`) | 2,120,240 | the player after the D-729 flash shrink (2026-12-13; 2,276,496 before it) |
| loader (`esp32c6_loader.bin`) | 1,020,496 | netstack + TLS 1.2 + littlefs + OTA, **no BLE** (1,278,896 at 2026-10-22) |

The loader is big because the Wi-Fi path needs the vendor Wi-Fi/PHY blobs
(≈220 KB of `ieee80211`/`pm`/`wpa`/… text), mbedtls with TLS and x509 (≈290 KB),
plus the Arduino/IDF core. Dropping the player itself (FX VM, JIT, keypoints,
micropb, LED drivers) saves only ≈500 KB.

**The loader has no BLE.** The BLE controller and heapless host cost ≈250 KB
(1,548,624 B with BLE). That space buys littlefs room for a 2048-LED map
(#335: the upload peaks at ≈245 KB) and keeps app headroom.

What the loader gives up is BLE Improv provisioning *while in recovery*. It
still has Wi-Fi:

- the credentials the app persisted (#311);
- the wired console's `PROV <ssid> <pass>` line.

The app does BLE provisioning as before. The case that now needs USB is narrow:
the app is broken, **and** the stored Wi-Fi network is gone.

**Two OTA slots don't fit:** 2 × 2.08 MB is more than the 3 MB the legacy table
gives apps. **A Wi-Fi loader plus one app slot doesn't fit in that 3 MB either**
(1.28 + 2.16 = 3.44 MB when the layout was chosen, and 1.55 + 2.16 with BLE; still 3.14 MB today). The only partition that can give room is littlefs, which
the legacy table sizes at 896 KB and which holds well under 100 KB in practice: a
512-LED map is about 20 KB, plus the topology, the effect (≤ 4 KB), the TLS
identity (1 KB), the colour LUT (1 KB) and keypoints. The 64 KB coredump partition
is unused on the C6.

## Flash layout

| Partition | Type | Legacy (huge_app) | OTA layout | |
|---|---|---|---|---|
| bootloader | — | 0x0 | 0x0 | unchanged binary (prebuilt IDF, app rollback **enabled**) |
| table | — | 0x8000 | 0x8000 | `firmware/loader/partitions_ota.csv` |
| nvs | data/nvs | 0x9000, 20K | 0x9000, 20K | **unchanged**: Wi-Fi creds (#311), name, LED config |
| otadata | data/ota | 0xe000, 8K | 0xe000, 8K | unchanged offset; bundles write it **erased** |
| loader | app/factory | — | 0x10000, **1344K** | 1,020,496 B image: 355,760 B (347 KiB) spare |
| spiffs (littlefs) | data/spiffs | 0x310000, 896K | **0x160000, 384K** | moved and shrunk, migrated by the loader; holds a 2048-LED map + topology upload (~245 KB peak) |
| app | app/ota_0 | 0x10000, 3072K | **0x1C0000, 2304K** | 2,120,240 B image: 239,056 B (233 KiB) spare (10.1 %); 173,520 B under the layout_test cap |
| coredump | data/coredump | 0x3F0000, 64K | — | dropped (unused) |

The table binary comes from `firmware/loader/gen_partitions.py`, which is
byte-identical to ESP-IDF's `gen_esp32part.py` for this CSV and for `huge_app.csv`.
`//firmware/loader:layout_test` holds the line:

- the loader fits with ≥ 16 KB spare;
- the app fits with ≥ 64 KB spare;
- nvs and otadata never move;
- loader + littlefs sit entirely below the legacy littlefs region (needed by the
  migration, below);
- an installed app always covers the legacy littlefs superblock.

## Roles and boot flow

The stock IDF bootloader boots `app` when otadata selects it, and `loader`
(factory) otherwise. App rollback is enabled in the prebuilt bootloader
(`CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE=y`): an app selected by
`esp_ota_set_boot_partition` boots **pending verify**, and if it resets before it
marks itself valid, the bootloader marks it **aborted** and boots the loader. This
is the same mechanism the swarm loader uses.

```
loader (firmware/loader/loader_main.cpp), every boot:
  0. littlefs: mount; first boot after the USB migration -> copy the legacy fs (below)
  1. decide (firmware/ota boot.rs loader_decide, host-tested):
       resume record in NVS (a transfer in progress)      -> recovery "incomplete"
       app handed over (NVS handoff): update / stay / crash loop -> recovery
       slot has no valid image                            -> recovery "no_app"
       app aborted (reset before it marked itself valid)  -> boot it again, 3 times per install
       ... after that, or invalid                          -> recovery "rolled_back"
       else                                                -> select the app, restart
  2. recovery: join Wi-Fi with the stored credentials (NVS "ledmapper"/ssid,pass,
     #311's keys) and answer over Bluetooth as the app does, serve wss:443 with the device's
     own TLS identity (littlefs /lfs/tls_id.bin), answer mDNS (_splanc._tcp, TXT
     mode=loader), take an image (ota_begin/ota_chunk/ota_finish).
     Back to the app after 5 min with nothing going on, whatever the reason, if it verifies;
     30 s after a refused offer. Clients that connect or offer again put this off to 15 min
     after the loader's start at most (after a refusal not at all); only an image that really
     comes in puts it off further (idle_return.h). Without an intact app it stays, without a
     limit.

app (firmware/player_app/ota_app.cpp):
  boot, first thing in setup(): the trial (trial.h, "The app's own trial" below): clear the
        loader's retry note, write the trial note, mark the image valid. Then safe start
        counts this start (safe_start.cpp, docs/design/safe-start.md: 3 failed starts in a
        row -> a safe start with small settings; 3 crashes in that too -> hand over to
        the loader if Wi-Fi is stored). On trial -> arm the RTC (LP) watchdog for 150 s.
  loop: on trial: up >= 20 s with the user's settings AND render task ticking AND reachable
        (Bluetooth, or a DHCP lease with the TLS identity ready)
        -> proven, disarm the watchdog, NVS last_result="ok".
        At 120 s: reachable -> kept, last_result="unconfirmed"; not reachable at all and
        Wi-Fi stored -> the loader, last_result="rolled_back".
        "unconfirmed" and healthy like that at a later start -> last_result="ok".
        Hung -> the watchdog resets at 150 s, which safe start counts as a crash.
  ota_begin: check the manifest's shape, size and version order, write NVS
        handoff=update, reply STATE_REBOOTING, select the factory app, restart.
```

### The app's own trial

Pending verify alone locked lamps out: any second reset before the app had been healthy for
20 s (two short power cuts, a cut and a restart after a changed setting) left the lamp in the
loader for good, and the loader had no Bluetooth then. So the app marks itself valid at once and
keeps the trial in its own NVS note. A power cut or a planned restart just continues it, and
a router that is gone fails nobody. An image that dies before `setup()` is still the
bootloader's to roll back. Safe start counts right behind the mark, so an image that crashes
in the first steps of `setup()` still ends in a safe start or in the loader.

The result is five entries, and the proven note is the last: a cut before it only repeats the
trial. At every start that isn't on trial, an image without a result (none at all, still the loader's
"installed", or its `pending` mark still set beside an "ok") writes all of them again after a good
minute, so a cut or a full store never leaves it unproven until the next update. An image installed
by cable gets its "ok" the same way.

A failed trial also clears `app_ver`: the image stays valid, and the loader refuses a package
older than a valid app's version, so the previous release could not be installed over it.
The same holds for an image that runs but hasn't proved itself ("unconfirmed", or still on
trial): offered an older package, the app accepts it and clears `app_ver` as its last step
before it restarts into the loader. A proven image keeps its version, and `sfloor` is never
touched.

Clearing leaves a note (`app_was`: the version and the start of `app_sha`). At every start past
safe start's decision the app puts the version back if no other image was installed since. So an
update that was offered and never finished leaves nothing behind, and no image proves itself
without a version.

What it can't cover: two early deaths in a row, both before the image is marked valid. The
loader's three retries do, and its return after 5 minutes. Builds without a loader slot (legacy layout, the
P4's radio-chip program) keep the old rule: `boot.rs` health, invalid at 120 s.

### No way into a dead end

Every state a lamp can be in with a loader of this version, and how its user gets back. No
row needs a cable. "Bluetooth" and "Wi-Fi" are both ways into the loader: over either it
takes a signed package and, where the table says so, new Wi-Fi details.

| State | Loader starts because | What happens | The way back |
|---|---|---|---|
| App intact | `update` (the app handed over) | takes the package; nothing for 5 min: back to the app | by itself |
| App intact | `requested` | the same | by itself |
| App intact | `crash_loop` | also takes new Wi-Fi details; 5 min: the app again | by itself; install another version over either way in |
| App rolled back, image intact | reset during its start | tried again, 3 times per install, each counted before it starts | by itself |
| App rolled back, image intact | `rolled_back` (tries used up) | takes package and Wi-Fi details; 5 min: the app again, and back here if it fails | by itself if the app can start; else install over either way in |
| ... and the settings store is full | the try can't be counted | counts as used up: the row above | as above |
| Slot half written | `incomplete` (power cut, link lost) | the transfer goes on where it stopped, over either way in; no time limit | finish the update |
| No app, or one that doesn't verify | `no_app`, or any other | stays reachable, no time limit | install over either way in |
| Stored Wi-Fi gone or changed, no app | any | Bluetooth takes new details or the whole package | over Bluetooth |
| Kiosk on, no app, its network there | any | no new Wi-Fi details; packages over either way in | finish the update over Wi-Fi or Bluetooth |
| **Kiosk on, no app, its network gone** | any | no new Wi-Fi details, but packages over Bluetooth: signed, not older; settings and lock stay as they are | finish the update over Bluetooth |
| **The loader can't start**, app intact | any | 3 failed starts (crash or hang), then the app is selected in flash; `ldr_fail` | by itself |
| ... and the power goes while the app is being selected | any | the selection has a checksum and counts whole or not at all: if not, the loader starts, fails 3 times and selects again | by itself |
| The loader can't start, no app | any | the next starts leave out Wi-Fi (3), then Bluetooth (3), then try both (3), and so on; one that works with one radio tries both again after 5 min with nothing going on | install over the way in that works |
| ... and it fails with Wi-Fi alone and with Bluetooth alone too | any | goes on trying, 3 starts each, without an end | none while both radios fail; the first start in which one works is the way in |

The last row is the only one without a sure way back. It takes a lamp whose app is gone and a
loader that fails with either radio alone, though it brought up both when it was written
(`probe`): in practice broken hardware.

A loader that dies before it has counted its start (its first instructions, a damaged image)
is not in the table: the bootloader starts it again and again, and no app code runs any more,
so nothing on the lamp can bring the app back, the trial start (`probe`) included. Only
prevention helps: the app checks a new loader's image header against the board before it
erases the old one, and the release tests start every signed loader, `probe` included, on
every board class.

#### While the app writes a new loader (#1989)

The app writes the factory partition itself (the loader can't replace itself); the loader in
place is then one of four states (`ldr_write.rs` `loader_state`, host-tested, with a search
that every state below reaches a working update by wireless moves alone). "Write a loader"
means any signed loader for the board, over Wi-Fi or Bluetooth: the release's, a later one,
or the lamp's own (the one it ran before the first write; its chain head is noted in NVS
`splanc_ldrw/own` before anything is erased, and again whenever a written loader is proven).
Writing its own back needs no marker and no visit: it has started on this lamp before. The
release bundle carries both packages (`loader_package` and `loader_return_package`, the
previous field release's loader), so this works without internet.

**What "proven" means, and when the return package helps** (host tests in
`firmware/ota/tests/ldr_write.rs`):

- A loader is proven only by the full proving visit: it started here and reported back
  (`ldr_up`). No write sets it. Writing back the lamp's own loader, or the return package,
  doesn't set it either: the write record is dropped, so the lamp is as it came, and only
  after the whole partition reads back as that loader (a cut before that leaves the record,
  judged half written, and the same package is taken again).
- The return package is the previous release's loader (1.19.5's), signed with
  `FLAG_PUBLISHED` (`ota_sign sign --loader --published`; the release check allows it on
  `loader_return_package` only, byte for byte the published loader). A lamp keeps the loader
  of its last cable install, and every published loader differs, so on most lamps the
  1.19.5 loader is not the lamp's own and has no marker: the flag is what lets it in. It
  counts only when it is covered by the signature (it is part of the signed bytes) and only
  while the loader in place is unproven, half written or failed. A missing or unknown flag
  means not set; no other check (signature, chip, size, layout) is skipped for it.
- So an unproven, half-written or failed new loader always takes the return package, and the
  lamp's own loader too. The loader that failed here is refused again (`loader_failed_here`:
  it was written and read back whole, then didn't start several times, so the same bytes
  would only cost another dark visit); after the return package, the user may offer it
  again, and it is written and visited as any new loader. A failed loader is never visited
  by itself.
- Once a new loader is proven, it is the lamp's own, and the return package is refused
  (`no_marker`: the flag doesn't count over a proven loader): the lamp doesn't go back to an
  older loader once a newer one has proven itself.
- A proven loader still takes a newer signed loader, so a fault found later is fixed over the
  air.
- An offer refused at its first block (for example `no_marker`) has already replaced the
  record, which then no longer says what is in place: unless the partition holds the lamp's
  own loader, the loader in place counts as half written (never handed over to, never
  visited) until a loader is written. The same holds for a write begun but not started
  (record at block 0) followed by another complete loader by cable: app updates wait for a
  loader written over the air (rare, and that write is always allowed, over any link).

**The record against the partition.** A cable install (web flasher) keeps NVS, so the write
record can outlive the loader it describes. The record is checked against the whole
partition by chain head (`reconcile`, about 1 s for a whole loader on a C6) before each
loader write, at a start after a write (a Writing or Written record), and right before every
app update hands over to the loader (the lamp is about to go dark anyway). A start with no
record or a proven one reads nothing (`start_reads_head`): nothing over the air changed the
partition since, and a cable install is caught before the next hand-over. There a loader
that doesn't verify answers `loader_unproven` (no hand-over, the app keeps running). One that
verifies but isn't the record's or the own note's (the lamp was reinstalled by cable after a
loader write over the air) drops the record and is noted as the lamp's own, as for a lamp
that never had one written, and the update goes on in the same request. An unproven, torn or
failed record keeps its rules: this never makes one of them trusted (a written loader still
proves itself first). A power cut between dropping the record and the hand-over leaves no
record and the old own note: the next offer does the same again. So that no check stops the app's loop for a second (control and
status answers wait on it), the heads for the sizes the record and the own note name are read
a block per loop pass after each start and after each write (`HeadWalk`); a check finds them
there, and reads the partition itself only when they aren't ready yet. Any write to the
partition drops them; a cable install restarts the lamp, so it can't leave a stale one. The
check itself: a verifying loader that
isn't the record's drops the record (it came by cable); every block in but the last store
failed marks it written; no record with the lamp's own loader noted needs the partition to
be that loader (else, if it verifies, it came by cable and is noted as the lamp's own; if
not, it counts as half written). With no record and no own loader noted (a lamp as shipped,
before any write over the air), "no record" rests on this: every write stores its record
before its first erase and drops it only after a whole read-back, so nothing over the air has
touched the partition since the loader the lamp came with.

| State | What happens | The way back |
|---|---|---|
| Write begun, partition not touched yet | the old loader is in place: updates, crash loops and "restart into the loader" as always | none needed; the write resumes later |
| **Half written** (power cut, link lost), or the partition doesn't verify | no hand-over to the loader; an app update is refused (`loader_unproven`); the app keeps running. A "forget Wi-Fi" wait is not wired at this version (`ota_app_forget_wifi_wait_ms` has no caller): the lamp has no command that forgets its Wi-Fi; Wi-Fi details change only by setting the lamp up again over Bluetooth, which stays reachable, and a half-written loader may be finished over Bluetooth (any flash size, no good starts needed) or over the new Wi-Fi; a power cut on the way keeps the record, and the same package resumes (host test `new_wifi_while_half_written_finishes_over_bluetooth_or_the_new_wifi`) | finish the write, or write another loader, over Wi-Fi or Bluetooth (Bluetooth allowed here even on 4 MB) |
| Written, not yet started here | no hand-over yet. A visit (`probe`, seconds dark, back by itself) proves it: (a) when the lamp is off or dark and nobody uses it (no app, nothing timed within 2 min, not a mesh member playing the group's look), at most 3 automatic visits; (b) within an update the user starts (`proving_loader`), every time; (c) after 24 h without a chance, one lamp of a mesh at a time — off until the dark time is measured | by itself at the next dark moment, or the next update |
| ... the visit gets no answer (power cut during it) | as above; automatic visits stop after 3 | the next update visits again; or write a loader |
| **Written, started and gave up** (`ldr_fail` = its marker version) | never handed over to; app updates refused (`loader_unproven`); the same loader again is refused (`loader_failed_here`) | write the lamp's own loader back (the one it ran before the first write, noted then: it needs no marker and no visit; once it reads back whole its record is dropped and it is in place), or another release, over Wi-Fi or Bluetooth; then the update |
| Written and proven (`ldr_up` = its marker version) | the loader in place, as always | none needed |
| ... and the settings store is full | a write whose record can't be stored doesn't begin (nothing erased); a record that lags keeps at most one block to rewrite | the write resumes once a later start has room |

**What the app does (#2615, `web/src/net/updaterStep.ts`).** An update over the air replaces
only the firmware, so a lamp updated to 1.20.0 still has its first loader and would never
refuse an update. The app therefore goes on after the firmware proved healthy, as the last part
of the update the user started: it offers the release's loader; while the lamp answers
`needs_starts` it restarts the lamp (`ota_reboot` to the app, answered with REBOOTING), at most
twice, and asks again after each start; then the write; then the proving visit, by offering the
installed firmware. Firmware that doesn't restart on request answers IDLE: the app asks the user
to switch the lamp off and on, twice, 30 s apart (the lamp's uptime says that it happened). The
app never sends a lamp into its old loader for this. Both loader packages have to be at hand
before the first byte. If the new loader doesn't start on the lamp, the return package goes back.
Left, interrupted or failed: the lamp runs its firmware, and its page offers the rest
(`loader_version` in `ota_status` is below 1.20.0 until a new loader has started there; 0, never
in its loader since a cable install, is not offered). Not while a show, a timer in the next 10
minutes, a group's loop or another member's restart is in the way. Boards without this loader
(ESP32-P4, Splanc MAX) and lamps reached over Bluetooth don't get it; over Bluetooth the page
says that it needs Wi-Fi.

### A loader that can't start

The bootloader starts the loader again and again, whatever happens to it, so the loader
counts its own starts (`start_guard_core.h`, host-tested): in RTC memory, right before the
heap exists and before Wi-Fi, Bluetooth, the settings store and the file system. The RTC
watchdog runs from the first line of the main task, so a start that hangs is one more
failed start after 2 minutes. Serving for 30 s with both ways in, or handing over to the app,
ends the row. A power-on clears the count, so switching a lamp off and on quickly is never
taken for failed starts; the choice "the app first" is in otadata and
outlives it.

### The XIAO's antenna switch

A XIAO ESP32-C6 needs two pins driven before its radio reaches the antenna (`board_id.h`).
The app always did that; loaders up to 1.19.5 don't, so such a lamp may hear its network, or
a phone's hotspot, less far in recovery than in the app. This loader drives them too.

### The loader's LED

Only without an intact app: the first LED on the lamp's stored pins, dim white. It blinks
slowly while the loader waits, and is steady while it receives. It starts after the start
count and both radios, and not at all after a bad start, without stored pins (the default differs per build, and the
loader can't tell them apart), or on a pin no
setting may take.

### Bluetooth in the loader

The same services as in the app. It takes only packages signed for this lamp, with the same
version rules as over Wi-Fi. New Wi-Fi details: never from a kiosk, and not while the
installed app can start and the loader is only here for an update or because somebody asked.
Somebody within Bluetooth range can therefore do no more than with the app: install an
official version that isn't older, or point a lamp that is already in trouble at another
network.

### The loader's marker

`loader_marker.h`: 20 bytes at 0x120 of the loader's image say what it can do (Bluetooth,
probe, returns by itself), so that the app doesn't send a lamp without stored Wi-Fi into a
loader that only knows Wi-Fi. No marker: a loader from before it.

### Keeping the IP across the handoff

Since #326 the netstack joins with the chip's **factory** Wi-Fi MAC, and clears any
stale association on rejoin. The AP's DHCP server leases by MAC, so the IP survives
every restart: the app → loader handoff, an install, and a power cut. Before every
**planned** restart (the handoff, booting an installed app, `ota_reboot`, the idle
return), `netstack_prepare_restart()` also sends the AP a Deauth (reason 3). The AP
then drops the association before the same MAC comes back.

### State (NVS namespace `splanc_ota`)

| Key | Written by | Meaning |
|---|---|---|
| `job` | loader | resume record: the 108-byte manifest + the persisted offset (112 B) |
| `handoff` | app | why the app restarted into the loader (1 update, 2 stay, 3 crash loop, 4 probe); one-shot |
| `app_ver`, `app_size`, `app_sha` | loader | the installed image's manifest version, size and digest; the app clears and restores `app_ver` ("The app's own trial") |
| `app_was` | app | the cleared `app_ver` and which image it was for, until the next start |
| `pending` | loader / app | version installed but not yet proven healthy |
| `retry` | loader / app | retries of the aborted app given for this install (at most 3); the app clears it at its first step |
| `trial` | app | this image's ELF hash (8 bytes), low bit 1 = it proved itself |
| `net` | loader | the loader had a lease when it booted the app |
| `last` | both | `installed` → `ok` / `unconfirmed` / `rolled_back` / `verify_failed` |
| `ldr_ver` | loader | the loader's version, so the app can report it |
| `ldr_up` | loader | its own version, once it served for 30 s or started for a probe with both radios up |
| `ldr_fail` | loader | its own version when it couldn't start 3 times in a row; a later good start removes it |
| `kepoch`, `krevoked` | loader | accepted key epoch and revoked key ids, never lowered ("Key rotation") |
| `sfloor` | loader | security-version floor, raised at every install |

The app reports `app_version` only while the slot still holds the image the loader
recorded. It re-hashes the slot once, lazily, so after a USB flash the version
reads as unknown (0).

## Image, manifest and signature

The manifest is **byte-for-byte the swarm loader's** (`swarm/net/src/manifest.rs`
in indoor_localization):

| off | size | field | |
|---|---|---|---|
| 0 | 4 | version | u32 LE: `major·10⁶ + minor·10³ + patch` (1.9.0 → 1009000) |
| 4 | 4 | size | image bytes |
| 8 | 32 | sha256 | of the image |
| 40 | 4 | flags | bit 0 = loader image (reserved: refused for now) |
| 44 | 64 | signature | ECDSA P-256 r‖s over SHA-256 of bytes 0..44 |

A release's **`.ota`** package is this manifest followed by the image.

**Checks:**

- The **loader** is the authority. It verifies the signature with mbedtls (the C6's
  ECDSA-verify and SHA accelerators) against the key compiled into it
  (`ota_key.h`, generated from `firmware/ota/keys/*.pub`).
- At boot the loader runs a known-answer test (`ota_kat.h`: a good signature must
  verify and a flipped bit must not). `sign_test` pins that file to the signer's
  output.
- Before the first erase, the loader checks the image header in chunk 0: magic,
  chip id 0x000D (C6), appended SHA, app descriptor.
- After the last chunk, the loader reads the whole slot back through SHA-256 and
  compares it with the signed digest, then runs `esp_image_verify`.
- The **app** checks only the manifest's shape, size and version order. It holds
  no key, so test images don't need a second app build, and a bad signature costs
  one round trip through the loader, which refuses it and returns to the app.

**Flags:** the manifest's `flags` carry the signing **key id** (bits 8–15), a
**security version** (bits 16–23) and the **board** (bits 24–31). All are inside the
signed bytes. Key id 0 at security version 0 is flags 0, the swarm's default, so the
108-byte layout is unchanged.

**Board:** 0 for a C6 app image; 1.. for a Splanc MAX board (max-ota.md). The MAX
trusts the same keys, so a MAX image is validly signed as far as the loader's ring
is concerned: the app's pre-check and the loader (`session::check_offer`) refuse
any board but 0 as `wrong_board`, and the MAX refuses board 0.

## Signing

**The release key.** The private key is the **`OTA_SIGNING_KEY` repository
secret**:

- Where it lives: Settings → Secrets and variables → Actions → *Repository
  secrets*. It is not an environment secret; the `firmware` job in
  `.github/workflows/release.yaml` has no `environment:`.
- Format: the raw P-256 **private scalar as 64 lowercase hex characters**, exactly
  the `private` line that keygen prints. Not PEM, not DER.
- Generate it with keygen, naming the key you are making (the full procedure and
  the other keys are under "Key names" below):

  ```
  bazel run //firmware/ota:ota_sign -- keygen --name release
  ```

  The output names the exact secret and file for that key:

  ```
  key: release (id 0)
  private (store as the OTA_SIGNING_KEY repository secret, never in the repo): <64 hex chars>
  public  (commit as firmware/ota/keys/release.pub): 04<128 hex chars>
  ```

  A new release key replaces a trusted one, so follow the rotation runbook below
  rather than overwriting `release.pub`.

The public half is committed as `firmware/ota/keys/release.pub`: the SEC1
uncompressed point as 130 hex characters, with optional `#` comment lines. Both
`ota_sign pubkey` and `ota_sign check-pub` print that same format, and
`//firmware/ota:sign_test` checks the committed key parses as a P-256 point in that
form.

**What the release workflow does:**

1. Builds the OTA bundle and the signer.
2. **Fails loudly** unless `ota_sign pubkey --key-env OTA_SIGNING_KEY` equals
   `ota_sign check-pub --in firmware/ota/keys/release.pub`. A wrong secret would
   sign images that every loader refuses.
3. Signs with key id 0 (`tools/ota_release.py`, `--security-version` defaults to 0).
4. Puts two loader packages into the C6 bundle, for the app to replace the loader on lamps
   in use: this release's (`loader_package`) and the way back (`loader_return_package`).
   The way back is the published loader named in `firmware/ota/loader_return.json`, pinned
   by its bundle's checksum. It is **never rebuilt**: a build of the same commit differs in
   its build time and hashes, and lamps must get back exactly what ran in the field.
   It helps only while the new loader is unproven, half written or failed: a proven one is
   the lamp's own, and the 1.19.5 loader is then refused (`no_marker`). Every release's
   loader differs, so most lamps never ran this one: it alone is signed as a published
   loader (`ota_sign sign --loader --published`), which a lamp takes without a marker or a
   visit.
   The written bundle is read back, and the job fails if either package is missing, not
   signed, or differs from its loader by a byte, if the way back isn't signed as published,
   or if any other package is.
5. Publishes `esp32c6-netstack-<ver>.ota`, `esp32c6-ota-<ver>.tar` and, when
   `firmware/ota/keys/epoch.bin` exists, `key-epoch.bin`.

**Test keys:** `keys/test.key` (id 0) and `keys/test_backup.key` (id 1) are
checked in and public. They sign HITL and development images for loaders built
with `--//firmware/ota:trust=test` or the `*_testkey` targets. Never ship a
test-trust loader.

**Dev builds:** sign with the test keys, or keep flashing over USB.

### Key names

Every OTA signing key has a name, a key id and one place its private half lives.
`ota_sign keygen --name <name>` prints exactly these, so a new key never gets
another key's labels:

| `--name` | id | Private half | Public half |
|---|---|---|---|
| `release` | 0 | the `OTA_SIGNING_KEY` repository secret | `firmware/ota/keys/release.pub` |
| `backup` | 1 | **offline**, cold storage; never in the repo or CI | `firmware/ota/keys/backup.pub` |
| `next` | 2 | offline until a planned rotation makes it `OTA_SIGNING_KEY` | `firmware/ota/keys/next.pub` |
| (reserved) | 3 | none: reserved for a possible future separate Splanc MAX key | none |
| (reserved) | 4 | none: reserved, as id 3 | none |

The C6 and Splanc MAX share this ring: MAX images are signed with the same
`release` key (and `backup` / `next` play the same roles). keygen has no name for
ids 3 and 4.

Without `--name`, keygen prints neutral labels: `private (store as the signing
secret, never in the repo)` and `public (commit as firmware/ota/keys/<name>.pub)`.

**Procedure** (any key; `next` shown):

1. Generate it and write the public half straight into the repo:

   ```
   bazel run //firmware/ota:ota_sign -- keygen --name next --pub-out "$PWD/firmware/ota/keys/next.pub"
   ```

   (Run it from the repo root: `bazel run` executes in its own directory, so
   `--pub-out` needs an absolute path, which `$PWD` gives.)

   `--pub-out` writes the header comment (key id, purpose) and the hex in the
   same format as the other `.pub` files. It only fills a missing file or an
   `UNSET` placeholder; replacing a real key needs `--force`, and a file name that
   doesn't match `--name` (say `--name next --pub-out …/release.pub`) is refused.
   Without `--name`, a file name that is a key name (`next.pub`) selects that key.
   The private half is never written to a file; keygen only prints it.
2. Copy the `private` line's hex to where its row in the table says: the named
   repository secret (Settings → Secrets and variables → Actions), or offline
   storage for `backup` (and for `next` until the rotation). Then clear your terminal scrollback.
3. Check the pair before committing:
   `ota_sign pubkey --key-env <SECRET>` (with the private hex in that variable)
   must equal `ota_sign check-pub --in firmware/ota/keys/<name>.pub`.
4. Commit only the `.pub` file.

On machines without the repo checked out (an offline machine for a backup key),
run the `ota_sign` binary directly with the same arguments, then carry only the
`.pub` file back.

**Signer subcommands** (`bazel run //firmware/ota:ota_sign -- …`):

- `keygen [--name N] [--pub-out F.pub] [--force]`
- `pubkey`
- `check-pub`
- `sign --key-id N --security-version S`
- `verify --ring 0=release.pub,1=backup.pub`
- `epoch --epoch E --revoke IDS --key-id SIGNER`
- `verify-epoch --ring …`
- `corrupt`

It uses pure-Rust P-256 (RFC 6979 deterministic signatures).

## Key rotation

**The keyring.** The loader compiles in a small keyring (`gen_key_header.py` →
`ota_key::kRing`):

| id | name | file | role |
|---|---|---|---|
| 0 | `release` | `keys/release.pub` | online: the `OTA_SIGNING_KEY` secret signs every release |
| 1 | `backup` | `keys/backup.pub` | **offline**, in cold storage; signs key-epoch records (and images, in an emergency) |
| 2 | `next` | `keys/next.pub` | a planned successor, committed one loader release before CI switches to it |
| 3, 4 | — | — | **reserved** for a possible future separate Splanc MAX key (+ backup); unused, in no ring |

The Splanc MAX updater trusts **this same ring** (`firmware/ota/ring.bzl`, one
source for both), so everything below — key epochs, `key-epoch.bin`, the runbooks —
covers MAX units too.

An `UNSET` entry verifies nothing. A manifest names its key id, and the loader
verifies it against **that key only**. The id has to be in the ring and must not
be revoked; otherwise the loader refuses with `unknown_key` or `revoked_key`.

**Key epochs.** A key-epoch record is 80 bytes: magic, an `epoch` number, a
`revoked` bitmask of key ids, and the signer's key id, followed by ECDSA r‖s over
those 16 bytes. Any trusted, unrevoked ring key can sign one. Clients send the
newest record they have in `ota_begin.key_epoch`. The release asset
`key-epoch.bin` is fetched by `update_firmware`, and the web app reads it from the
bundle.

The loader accepts a record only if:

- its epoch is above the stored epoch;
- its revocations include every revocation already stored (they never shrink);
- it doesn't revoke its own signer;
- its signer isn't already revoked.

It then persists `kepoch` / `krevoked` in NVS (namespace `splanc_ota`). An older
or equal epoch is ignored. Neither value is ever lowered, and an NVS erase (USB
`--erase-fs`) is the only reset. `ota_status` reports `key_epoch`,
`revoked_keys` and `security_floor`.

**Anti-rollback:**

- **The version check is not a security boundary.** It refuses a lower manifest
  version unless `allow_downgrade` is set, but the client sets that flag, and so
  could anyone on the LAN replaying an old, validly signed image.
- **The security floor is the boundary.** The loader keeps `sfloor`, the highest
  security version it has installed, raised at every successful install, and
  refuses any image below it (`security_floor`) whatever `allow_downgrade` says.
- **Releases raise the security version** (`ota_release.py --security-version
  N`) when they fix a vulnerability. Installing that release makes every older
  release uninstallable over the air on that device. A USB flash still works:
  physical access is trusted.

- **The version floor** (`VERSION_FLOOR` in `firmware/ota/src/manifest.rs`, 1.20.0):
  no image older than it is installed over the air, whatever `allow_downgrade`
  says (also `security_floor`).
  - It is compiled in, not stored: a storage reset can't clear it, and nothing
    can be damaged. It applies while the installed app is 1.20.0 or later, isn't on trial, its last result
    is `ok`, and nothing says that it can't start (three failed starts in a row, safe start's
    notes): app and loader follow the same rule (`firmware/loader/version_floor.h`). In doubt
    every correctly signed version is taken. A P4 leaves out the last result, which speaks of its
    other slot.
  - A 1.20.0 that hasn't proved itself must always be able to go back.
  - It covers app packages. Loader packages are the app's to judge (`ota_ldr_write.h`).
  - An image that is itself older or a development build applies none, so no
    image refuses its own version. 1.20.5 still takes 1.20.0.
  - A release can't be made without it: `ota_release.py` reads the finished images and
    stops if one lacks the floor, was built as another version, or trusts a test key.
- **A P4 lamp and its C6** (`C6_FLASHER_FLOOR`, 1.19.4): firmware before 1.19.4 can't talk to a C6 on
  the layout with the small flasher, so a C6 update cut off later would leave the lamp without
  Wi-Fi and Bluetooth. Such a lamp refuses it (`radio_layout`) before anything is written, whatever
  `allow_downgrade` says and even while its own image is on trial. Only a C6 known to have the old
  layout is exempt: a board with the IO9 wire whose front end, answering now, has no flasher.

### Runbook: planned rotation (`release` → `next`)

1. Generate the successor offline: `ota_sign keygen --name next --pub-out keys/next.pub`.
   Commit the public half it wrote.
2. Ship a firmware release. The next migration (USB), or future loader
   self-update, puts the new keyring on devices. **Today the loader changes only
   over USB**, so in practice step 2 rides on the next USB migration. Until
   then, devices keep trusting only `release` + `backup`.
3. Once every device that matters runs a loader that has `next`:
   - In the repo, swap the roles: the new key becomes `release.pub`, the old one
     moves out.
   - Point the `OTA_SIGNING_KEY` secret at the new private key.
   - Optionally, sign an epoch (with the old release key or the backup) that
     revokes the old id, and commit it as `keys/epoch.bin`.
4. Destroy the old private key.

### Runbook: the release key is compromised

1. **Take the backup key out of cold storage.** On an offline machine:

   ```
   ota_sign epoch --key-file backup.key --key-id 1 --epoch <stored+1> --revoke 0 --out epoch.bin
   ```

   Then check it: `ota_sign verify-epoch --ring 0=keys/release.pub,1=keys/backup.pub --in epoch.bin`.
2. **Commit `epoch.bin` as `firmware/ota/keys/epoch.bin`.** Every release now ships
   it as `key-epoch.bin`, and every client sends it with `ota_begin`. Each device
   applies it at its next update attempt, and from then on refuses anything
   signed by the stolen key. A device that never gets an update attempt stays
   exposed; push an update to all of them (`update_firmware {players: "all"}`).
3. **Generate a new release key** (`keygen --name next --pub-out keys/next.pub --force`).
   Put its private half in `OTA_SIGNING_KEY` and commit the new `keys/next.pub`.
4. **Bridge releases:**
   - Until loaders carry the new key, sign releases with the **backup** key
     (`ota_sign sign --key-id 1`, by hand on the offline machine), so revoked
     devices can still be updated.
   - The next USB migration ships a loader with the new key, after which CI signs
     with it (a planned rotation).
5. Put the backup key back in cold storage.

**The backup key (provisioned 2026-10-22):** the owner generated it on an offline
machine and committed only the public half, `firmware/ota/keys/backup.pub`. Every
loader built from then on trusts it. Loaders flashed before that have an `UNSET`
backup slot, so a compromise of `release` can only reach them by a USB re-flash.

To make a replacement backup key, run `ota_sign keygen --name backup --pub-out
keys/backup.pub --force` on the offline machine, or use plain `openssl`:

```sh
openssl ecparam -name prime256v1 -genkey -noout -out backup.pem
openssl ec -in backup.pem -outform DER | head -c 39 | tail -c 32 | od -An -v -tx1 | tr -d ' \n'  # private (64 hex)
openssl ec -in backup.pem -pubout -outform DER | tail -c 65 | od -An -v -tx1 | tr -d ' \n'      # public (130 hex)
```

Store the private half offline, never in the repo or CI. Commit only the public half.

### Loader self-update: not implemented (USB only)

Keyring changes, and any loader change, need a USB flash today. Here is why
updating the loader over the air isn't safe in this layout:

- **Only the app can write it.** The loader can't overwrite the factory slot
  while running from it, so the app would erase and rewrite the 1.3 MB factory
  partition (≈10–15 s of erase + program).
- **A power cut in that window leaves no valid loader.** The app still boots
  (otadata selects it), but any later crash or rollback lands on an invalid
  factory image and the device needs USB. There is no second loader copy to fall
  back to: an A/B pair doesn't fit (the loader slot has ≈347 KiB spare, not a second 1 MB copy).
- **A bad loader has the same effect,** even when correctly signed.
- **What a safe version would take:** an A/B loader pair. That doesn't fit in
  4 MB next to a 2.2 MB app slot. An alternative is a tiny immutable first stage
  that picks between two loader images, which would also have to fit.
  `FLAG_LOADER` stays reserved and refused until then, so a loader image can't be
  installed by accident.

## Transport (player protocol, `ledmapper.proto`)

| ClientMessage | # | | ServerMessage | # |
|---|---|---|---|---|
| ota_begin{manifest, allow_downgrade, key_epoch} | 70 | | ota_status | 32 |
| ota_chunk{offset, data ≤ 4096} | 71 | | | |
| ota_finish | 72 | | Welcome.ota (loader only) | 16 |
| ota_abort | 73 | | | |
| get_ota_status | 74 | | | |
| ota_reboot{TARGET_APP / TARGET_LOADER} | 75 | | | |

The sensor core landed on client 48–56 and server 27–30, and #325's firmware
ramps take client 60–62 and server 40. These numbers leave client 57–69 and
server 31 free for other in-flight branches.

`ota_reboot{TARGET_APP}` to a running C6 app restarts it plainly (`REBOOTING`, then a
restart 0.4 s later, not through the loader), so a client can collect the clean starts a
loader write needs. A pending restart into the loader is called off instead (`IDLE`).
It is refused with `IDLE` and `not_proven`, `loader_writing`, `safe_start` or `not_settled`
(this start not yet counted good, about 20 s after it).

**Flow:**

1. `ota_begin` to the app gets `REBOOTING`.
2. The client reconnects to the loader (its welcome has `ota.mode = MODE_LOADER`
   and features `ota, loader, tls_info`).
3. `ota_begin` again gets `RECEIVING` plus `offset`.
4. Each `ota_chunk` gets `ota_status` with the next offset (stop-and-wait, one TLS
   record per chunk).
5. `ota_finish` gets `INSTALLED`; the device boots the app.
6. `get_ota_status` reports `last_result` (`ok` or `rolled_back`).

**Resume:** progress is persisted every 64 KB and at the end. `ota_begin` with the
same manifest resumes at the persisted offset rounded down to a sector. That
sector is erased again, so a half-programmed sector never survives into the image
(`session.rs`; every cut point is exercised on a simulated NOR flash in
`ota_test`).

**Throughput:** 4 KB chunks. Each chunk costs one RTT plus a ≈40 ms sector erase
and a 4 KB program. See the HITL numbers for the rig's tunnelled path.

**Other requests:** the loader also answers `hello`, `time_sync_ping` and
`get_tls_info`, so a stock client's connect sequence completes. Every other arm
gets `error{unsupported}`. The loader decodes ClientMessage by hand
(`firmware/ota/src/wire.rs`), and `wire_test` checks every field number against
the generated host bindings.

**Pull from GitHub:** the loader doesn't fetch images itself. The netstack has no
TLS client, so a pull through `https://splanc.pages.dev/gh-asset` would need one.
Clients push instead, which works from a phone, a laptop, the agent and the
bridge.

## UX

- **Web app, Flash screen:** when the connected device advertises `ota` (or sits
  in its updater), the screen offers **"Update ⟨name⟩ over Wi-Fi"** above the USB
  flash. It needs no Web Serial, so it also works on iOS and Android. Progress
  shows handoff, transfer %, verify, reboot and the health check.
- **Device in the updater:** the connection pill reads "in updater" and a toast
  points to the Flash screen. After `update`, `requested` and `crash_loop` the app slot is
  still whole, so the screen also offers **"Start without updating"**
  (`ota_reboot{TARGET_APP}`, then 30 s of watching: the app is pending verify again, and a
  restart before it is healthy rolls it back). The loader refuses the rest with `no_app`.
- **Wi-Fi check:** before it hands over, the app pings the lamp once a second for 30 s. A
  lost connection, an answer later than 3 s or a lamp off its network counts as unsteady;
  the user can skip the check or update anyway.
- **A stopped transfer:** the app waits for the lamp for as long as its page is open (the
  loader keeps the job and its network without a time limit) and resumes by itself. The
  agent and the bridge keep the 180 s limit.
- **Package source:** the `.ota` comes from the release bundle
  `esp32c6-ota-<ver>.tar`, which carries it inside, or from a cached copy for
  offline use.
- **Entry point:** the connected device's own sheet (Devices) has **Update firmware**;
  the add-device row's chip icon is for flashing a new board over USB. Before offering
  the Wi-Fi button the sheet asks the app for `get_ota_status`: a legacy-layout app
  (it still advertises `ota`) gets the "needs a one-time USB update" note instead.
- **Driver:** `web/src/net/otaUpdate.ts`, shared with the agent.
- **Reconnects (the browser path):** the app and the loader restart without closing
  the socket, so the browser's socket goes half-open and only TCP keepalive (Chromium:
  45 s) would notice. After a REBOOTING/INSTALLED reply the driver waits 1.5 s and
  calls `expectRestart()`, which abandons the socket at once (a browser `close()`
  waits ~60 s for a closing handshake the restarted peer never answers). While any
  `waitForWelcome` is pending the client keeps retrying the same target at a ≤2 s
  backoff, past its cert-trust give-up, until the wait's own deadline (180 s per
  restart). The sheet shows "Waiting for the updater (N s)"; a timeout ends in a
  failure with recovery text, never a silent spinner. A device that comes back as
  the app is asked again (up to 3 handoffs). Chunk and begin replies get 30 s (as in
  the Python client); a timed-out chunk resumes on a fresh connection.
- **Agent:** `update_firmware {version: "latest" | X.Y.Z, allow_downgrade?, players}`
  fetches the release's `.ota` (`esp32c6-netstack-<ver>.ota`). For development,
  set `SPLANC_OTA_PACKAGE=path`. It rolls out **canary-first**: one player alone,
  and the rest in parallel only if it came back healthy. This is the swarm's canary
  rule turned into a rollout policy. It reports MCP progress
  (`notifications/progress`) per phase and per 10 %.
- **Bridge:** it hosts the same MCP server, so `update_firmware {players: "all"}`
  updates every fixture.

## One-time migration (USB, from the legacy layout)

The new app slot covers the old littlefs region (0x310000–0x3F0000), so a single
write of all five images would destroy the user's maps and TLS identity before
anything could copy them. The migration runs in **two phases**:

1. Write everything **below** the app slot: bootloader, table, **erased otadata**,
   loader. Nothing at or after 0x1C0000 is touched, so the old filesystem is
   intact.
2. Reset. The loader boots first (otadata is erased) and, on its first boot:
   - formats the new littlefs at 0x160000;
   - mounts the old region read-only through a hand-made partition view (it
     overlaps `app`, so it can't be registered);
   - copies every file across (temp files skipped);
   - writes `/lfs/.ota_migrated`;
   - logs `[loader] migrate: done legacy=1 copied=N failed=0`.

   Until the marker exists, every boot redoes the copy from a fresh format, so a
   power cut mid-copy just starts over.
3. Write the app (phase 2). The loader finds a valid app and boots it. NVS (Wi-Fi
   credentials from #311) was never touched.

**Who runs it:**

- The **web flasher** (`web/src/flash/installSteps.ts`) looks for the old filesystem
  itself, at 0x310000, whatever the partition table says: an install that was cut
  off may have written the new table already.
  - **Old filesystem there, not copied yet:** the two phases. It clears the new
    storage area first (never between the phases), waits `wait_seconds`, reconnects
    to the ROM, and writes the app only when `/lfs/.ota_migrated` says that every
    file was copied. A formatted filesystem is no proof, because the loader formats
    before it copies.
  - **Old filesystem there, already copied** (the app write was cut off): one pass.
  - **No old filesystem:** one pass. A storage area without a littlefs superblock,
    left by other firmware, is cleared, because the firmware formats only a blank
    area (#2041). An area with one is left alone, so a reinstall keeps the map.
  - **The old area can't be read, or two reads differ:** nothing is written.
  - **ESP32-P4:** only the storage rule (clear foreign bytes, keep a filesystem). Its
    storage never moved, and lies where an old C6 has its own.
  `web/tests/installSteps.test.ts` runs these steps against a simulated lamp, with the
  power cut after every write and a second install after each cut.
- The bundle's `flash.json` carries an `ota` block (`app_offset`,
  `legacy_migration.phase1_below`, `wait_seconds`, `package`).
- **Release assets:**
  - `esp32c6-ota-<ver>.tar` is the new layout, and the only one the app installs.
  - `esp32c6-netstack-<ver>.tar`, the legacy layout, was published up to 1.19.x
    (#2031). A board that still has it answers `get_ota_status` with
    `error=legacy_layout`, and the app asks for one install over USB.
  - `esp32c6-netstack-<ver>.ota` is **not** the old layout: it is the Wi-Fi update.
    Installed agents and bridges download it by that name, so the name stays.

## Testing

**Host tests** (all in `bazel test //...`):

- `//firmware/ota:ota_test` covers:
  - SHA-256 known answers;
  - the manifest layout;
  - the image-header gate;
  - offer checks;
  - ordering and erase planning;
  - persist cadence;
  - every power-cut point resuming to the exact image on a simulated NOR flash;
  - the loader decision table;
  - the crash-loop counter;
  - the health verdicts.
- `:wire_test` checks the hand codec against the generated bindings.
- `:sign_test` uses real P-256: sign, verify, tampering, wrong key, and KAT drift.
- `//firmware/loader:layout_test` holds the size and layout invariants above.
- `//web:otaUpdate_test` and `//pi/hitl/tests:hitl_test` (`test_ota_core.py`) run
  the web and Python drivers against a simulated device: handoff, reset mid-stream
  and resume, rollback, bad signature, legacy layout.
- `//web:partitionTable_test` and `//agent:firmware_test` cover table parsing,
  package resolution and the canary rollout.

**Web journey** (`//pi/hitl/harness:web_ota_journey`, tags `hitl_web` + `manual`,
opt-in): the same update through the real web app in headless Chromium, through
`lan_relay.py` in the reservation container (a phone's LAN socket semantics; it can
emulate a slow Wi-Fi rejoin after each restart, a mid-transfer stall and a lamp that
stops answering while the app looks at the Wi-Fi). It starts in the updater, with
"Start without updating". The OTA gate
below drives the Python client, which can't see a bug in the browser path.

**HITL gate** (`//pi/hitl/harness:ota_gate`, tags `hitl` + `manual`, one reservation):

1. **migrate:** legacy bundle, provision, upload a 120-LED map, read the cert pin,
   then the two-phase USB migration. The device must rejoin with no provisioning,
   with the same cert and the same stored map bytes.
2. **upgrade:** A → B, which reports `+b`.
3. **crash:** an image that aborts at boot rolls back; B over the air recovers it.
4. **unhealthy:** an image with no render task is still reachable, so it stays and reports
   "unconfirmed" at 120 s; B replaces it.
5. **powercut:** a chip reset half way through the transfer, then resume and
   verify. The rig can reset a DUT over USB but can't cut its power. The reset
   aborts the flash write the same way, and its reset reason is external, like a
   power-on.
6. **badsig:** one flipped signature bit is refused (`bad_signature`), and the
   device returns to its app.

Every image is signed with the test key, for the test-key loader.

## Convergence with the swarm loader

| Concept | swarm (indoor_localization) | Splanc |
|---|---|---|
| Who owns updates | `loader` factory app | same |
| App slot | `main` ota_0 | `app` ota_0 |
| Rollback | IDF app rollback; RTC watchdog health deadline; canary rule | same mechanisms; health = render + TLS (+ net); canary-first rollout in the agent |
| Manifest | 108 B, ECDSA P-256 over SHA-256 of 44 B | **identical** (per-product keys) |
| Staging | separate `staging` partition (the image is ≈450 KB) | none: 4 MB can't hold a second 2 MB copy, so the loader writes the slot directly and recovery *is* the loader |
| Transport | UWB pages (Deluge-style) + serial push | wss, stop-and-wait chunks |
| Crash-loop after validation | open item in its WORKLOG | implemented (RTC counter → loader) |
| Loader self-update | reserved (FLAG_LOADER) | reserved, refused |

The core (`firmware/ota`: manifest, session, boot decisions, health) is no_std,
dependency-free Rust, so a future swarm-plus-splanc loader can share it, as the
swarm's `swarm/net` is shared today. Its transports sit on top of the same
manifest and boot decisions.

## Limitations and follow-ups

- **Loader updates** are USB-only. They need their own anti-brick story (a bad
  loader has no recovery).
- **Post-validation hangs** become a counted reset only if a watchdog fires; the
  task WDT watches the idle task, not the loop task.
- **No true power-cut on the rig:** the reset test stands in for it.
- **littlefs is 192 KB** (was 896 KB). That is enough for today's data, but an
  on-device effect library would need flash that a 4 MB part doesn't have.
- **The OTA client is single-session per device.** An update holds the device's
  wss slot for its duration.

## HITL results

`//pi/hitl/harness:ota_gate`, every phase in one reservation on rig-2 / c6-003f08
(ESP32-C6FH4, 4 MB).

**Run 9, 2026-10-22: verdict PASS** (migrate, upgrade, reset mid-transfer, bad
signature), on main with #336's join guard and the 12 s fallback removed:

| phase | result | numbers |
|---|---|---|
| migrate (USB, two phases) | PASS | 512-LED map, Wi-Fi and TLS identity kept |
| upgrade A→B | PASS | 96 s total; 2.16 MB in 35 s |
| reset mid-transfer | PASS | 104 s total. After the reset the loader joined on the factory MAC (auth answered in 5.9 s, same IP 10.42.0.52), resumed at 1,048,576, verified and booted B; the app came back on the same MAC and IP |
| bad signature | PASS | refused (`bad_signature`), back to the app |

**Run 8, 2026-10-22: verdict PASS.** Layout loader 1344K / littlefs 384K / app
2304K, rebased on main (#311, #326 factory MAC, the sensor core), 512-LED map.

| phase | result | numbers |
|---|---|---|
| migrate (USB, two phases) | PASS | loader copied 3 littlefs files (512-LED map, topology, TLS identity); rejoined Wi-Fi with no provisioning; same TLS cert pin; same map, byte-identical |
| upgrade A→B | PASS | 96 s total: handoff 31 s, 2.16 MB in 36 s (58 KiB/s through the rig tunnel), verify 0.6 s, boot 28 s, healthy at 20 s uptime; runs `+b`, map kept |
| crash at boot | PASS | the bootloader rolled it back to the loader; B over the air recovered it (66 s) |
| never healthy | PASS | the health check rolled it back at 120 s (202 s total); B recovered it |
| reset mid-transfer | PASS | chip reset at 1.08 MB. The AP never answered auth for the factory MAC, so after 12 s the netstack fell back to a random MAC (new lease). The loader resumed at 1,048,576, verified and booted; the app came back on the factory MAC and its usual IP |
| bad signature | PASS | refused (`bad_signature`), nothing written, the device returned to its app |
| key rotation | PASS | image signed by the (test) backup key with an epoch revoking the release key: installed; then a release-key image refused (`revoked_key`); status reports epoch 1 / revoked 0x1 |

Run 6 (2026-10-21, previous layout 1600K / 192K / 2240K, BLE in the loader) also
passed every phase.

**Rejoin after a reset (netstack).** After an *unplanned* reset in the middle of
traffic, the AP can keep a stale association for the factory MAC and ignore
authentication. Run 8 papered over this with a 12 s random-MAC fallback in this
branch; that duplicated #336's join guard (a sequence-numbered disassoc + deauth
goodbye re-sent every second, random MAC only after 60 s) and has been removed.
OTA adds one thing on top: before a *planned* restart (handoff, install,
`ota_reboot`) `netstack_prepare_restart()` sends the same goodbye straight away,
so the next boot's join doesn't have to wait on the guard.
