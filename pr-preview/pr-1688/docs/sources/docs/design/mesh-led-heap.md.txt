# A lamp's LEDs and its room for the mesh

Status: measured 2026-12-25 on a rig-5 ESP32-C6 (c6-70c6bc, netstack meshdev image,
one channel). The owner decides on any limit users would notice. Section 6 lists those
decisions.

## 1. The budget

A lamp in no mesh listens for an open mesh to join (show mode, mesh.md §7.3a). Listening
turns the mesh on, so the lamp needs MESH ON's block in one piece plus headroom:

| Part | Bytes | What it is |
|---|---|---|
| Block | 56,800 | `ns_mesh_size` rounded to 16 (42,480 on main; 40,496 after #1622) plus the 14,336 B tick stack |
| Heap floor | 24,576 | `kHeapFloor`: what the player keeps free in normal running |
| Bluetooth connect | 10,240 | `kBleConnect`: a phone's connection takes ~9.7-9.9 KB at once, before discovery pauses |
| Listening mesh + app session | 6,144 | `kAfterOn`: the mesh's own allocations after ON (~1.7 KB) and the app's wss/TLS session (~4.4 KB) |
| **Needed free** | **97,760** | block + 40 KB headroom |

A trial of 34 KB headroom for retries after boot (it dropped the 6 KB) failed on hardware.
At 600 LEDs a phone connecting while the lamp listened left 20,976 B free, under the floor
(section 3). The 6 KB is not boot-only, and `mesh_disc_pause.h` now says so.

## 2. What an LED costs

The LED buffers are sized at boot for the configured LEDs (`led_store_begin`), with a
minimum of 512 (`kDefaultLedCapacity`):

| Buffer | Bytes per LED | Note |
|---|---|---|
| `leds` (Rgb) | 3 | |
| Store (`lm_led_store`) | 19.125 | frame store, F24-packed caches (#335) |
| PARLIO transmit buffer | 9 per LED of the buffer | sized for **twice the longest channel** (so 18 per configured LED on one channel) |
| **Total, one channel** | **~40.1** | logged: 600 LEDs = 24,132 B, 650 = 26,140 B, 1024 = 41,144 B |

Between 650 and 1024 LEDs the measured idle free heap falls by 39.8 B per LED, which is
this model.

## 3. Measured

`mesh_reform_heap`, 5 cycles each (3 with a phone holding Bluetooth through a wss
session, 2 kiosk-style). The 34 KB rows are the failed trial in section 1. Today's rule
is 40 KB, which needs 97,760 B free.

| LEDs | Boot free | Idle free | Largest block | Listens at 40 KB? | Listens at 34 KB (91,616)? | Lowest free (min ever) | Floor kept? |
|---|---|---|---|---|---|---|---|
| 512 | (not captured) | 99,784 | 56,308 after a cycle | yes | yes, resumes in 1 s | 29,152 | yes |
| 600 | 93,808 | 91,596 | 75,764 | no | once (boot + 2 s), then 20 B short | **20,976** | **no** |
| 650 | 91,644 | 89,504 | 73,716 | no | no (2.1 KB short) | 78,320 (mesh never on) | yes |
| 1024 | 76,736 | 74,604 | 59,380 | no | no | — | — |

What the 600-LED row shows, from the serial log:
- MESH ON at 92,188 B free left 35,264 B.
- The app's session took that to 30,864 B.
- A phone's connect took it to 20,976 B before discovery paused and MESH OFF freed the
  block.

The 512-LED lamp's one failed cycle was contiguity, not free space: its largest block was
56,308 < 56,800 with 99.6 KB free. That is the hole MESH OFF leaves once a small allocation
lands in it. #1622's smaller block fixes it.

**Today's limit:** at 40 KB a single-channel C6 listens only at about the 512-LED minimum
buffer size (the 512-LED lamp listened; the model puts it within ~100 B of the edge). At
600 LEDs, boot free is 93,808 against the 97,760 needed: 3,952 B short.

## 4. Levers

| Lever | RAM freed at 512 / 1024 / 2048 (1024+1024) LEDs | Listen limit (one channel, 40 KB) | Risk | Recommendation |
|---|---|---|---|---|
| None (today) | — | ~512 (the minimum buffers) | — | — |
| **1x transmit buffer on one channel**: size the PARLIO buffer for the strip, not twice it, when only one channel is configured | **4,608 / 9,216 / 0** | ~645 (~710 with #1622) | None on the wire: the same whole-frame DMA and the same single-lane layout. Adding a second channel later needs the restart it already does for outgrowing the buffers. | **Do it** (own PR, not the patch release). It saves 9 B per LED on every single-channel C6 lamp, mesh or not. |
| #1622 (topic state off MESH ON's block) | 1,984 at every count | +~60 | none (in review) | land it |
| Streaming ring: 2 x 2 KB GDMA descriptors refilled from an interrupt, plus a 3 B/LED source snapshot so render still overlaps transmit | 3,592 / 11,272 / 8,200 (vs today; that is −1,016 / +2,056 / +8,200 vs the 1x buffer) | ~640: no better than the 1x buffer at these counts | **High.** It needs our own driver below the IDF (the C6 PARLIO driver has no loop transmission), an IRAM-safe interrupt, and the encoder tables in RAM. A late refill repeats stale data or latches the strip early: exactly Bug A (#261's RMT ring, ~30 bad frames per 30 s). Flash ops mask non-IRAM interrupts for tens of ms. | **Don't**, unless a 1024+1024 lamp needs the 8 KB; expect 8 KB, not the 14-18 KB older notes estimated (they leave out the snapshot). |
| Ring without the snapshot (render waits for the wire) | ~14.3 KB at 2048 | — | Frame rate at 2048 falls from ~20 to ~12.6 fps | no |
| Fewer samples per bit | — | — | WS2812 timing needs 3 samples per bit at 2.5 MHz; 2 can't make a 0 bit | not possible on the C6 |
| RMT backend | ~6 KB more than 1x at 1024 | — | It is the Bug A design | rejected |
| Smaller headroom (34 KB) | 6,144 | ~150 more | Breached the floor on hardware (section 3) | rejected |

The streaming-ring row would need these hardware tests before it ships:
- 0 bad frames on the `led_timing` logic-analyzer gate at 1024 and 1024+1024, in every
  mode;
- the same during TLS bursts, BLE and continuous littlefs writes, on a flash
  auto-suspend DUT and one without;
- an underrun counter at 0 for 30 minutes.

## 5. What the lamp and the app do now

- **The lamp says why it isn't listening.** `get_mesh` with the mesh off carries
  `MeshState.listen` (field 38): the state (listening, paused for a phone, waiting for
  memory, off, member without room), the free heap and what it needed, and `too_many_leds`
  when even the boot's own attempt was short. It also estimates the most LEDs at which the
  lamp would listen (`max_leds`).
- **The app says it plainly** in the Mesh section and Device information: "Too many LEDs
  to join a mesh by itself", with the configured count and what to do (about N or fewer
  LEDs in Hardware Setup, then restart).
- **MESH ON keeps the floor.** A fresh block that would leave less than 24 KB is refused
  (the console, and the app joining a mesh); `MESH ON force` overrides it. A lamp already
  in a mesh still turns its mesh on at boot below the floor, with a warning, so this
  firmware doesn't drop it out of its mesh.

## 6. For the owner to decide

1. **Cap LEDs to keep mesh room?** Not recommended. With the 1x buffer and #1622, a
   single-channel C6 listens up to ~710 LEDs; above that, the app explains and the lamp
   plays on its own. A cap would refuse configurations that work today.
2. **A many-LED lamp already in a mesh** keeps turning its mesh on at boot below the floor
   (warned). The alternative, refusing, takes it out of its mesh after an update. Keep the
   warning?
3. **Joining by hand on a many-LED lamp** ("Add to mesh" in the app) is now refused below
   the floor, with the reason. Should the app offer an override?
