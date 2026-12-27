# Safe start: no setting may lock a lamp out

Status: draft, 2026-12-27. The audit is from reading `main` at `22b104aa38`. Nothing in it was
reproduced on a board for this document.

**The rule (owner, 2026-12-27):** "There should be no series of permitted user input which causes
a device to be locked out wirelessly, for any reason. Users should never have to physically
disassemble their fixtures to rescue a board."

Two lines of defence:

1. **Refuse** what is known to cut a lamp off, and ignore it at boot if it is already stored.
2. **Safe start** for what we didn't foresee: a lamp that doesn't come up reachable starts with
   safe settings, and says so.

"Locked out" means that no phone can correct the lamp, over Wi-Fi or Bluetooth. Needing to be near
it is fine. Opening the fixture or plugging in a USB cable is not.

## Audit, worst first

"P4" is the P4 + C6 board. Its only way to the outside is the link to its C6.

| # | Boards | Input | What happens | Way out today | Verdict |
| --- | --- | --- | --- | --- | --- |
| 1 | P4 | 2,048 LEDs with Ethernet | No memory is left for the link to the C6 | USB | **Locks out** on 1.19.5; fixed on `main` (`p4_big_lamp`) |
| 2 | P4 | An LED output on GPIO 14-19 (the link) or 54 (the C6's reset) | The app offers these pins after a warning. The lamp stores them and applies them at every boot | USB | **Can lock out**; needs a board test |
| 3 | P4 | A stored effect or driver that crashes the player | No crash guard: it restarts for ever. The C6 stays visible, but the P4 takes its updates in the app, so none can be installed | USB | **Can lock out**; no such effect known |
| 4 | C6 | The same crash, on a lamp without working stored Wi-Fi | Three crashes hand over to the update loader. It has no Bluetooth and waits for ever | USB | **Can lock out**; no such effect known |
| 5 | C6 | The same crash, with Wi-Fi | The loader is reachable, but the stored data stays. A new version that crashes on it too is rolled back | None wireless | **Can lock out** (reachable, not repairable); no such effect known |
| 6 | C6 | An update cut off by a power cut, then a new router or password | Only the loader runs, and it knows only the old network | A network with the old name and password | **Can lock out**; a known limit in [ota.md](ota.md) |
| 7 | C6, P4 | A forgotten kiosk owner password | Visitors can play the lamp. Settings and updates stay locked | USB console `kiosk off` | **Locks the owner out**, by design |
| 8 | C6, C3 | Many bright LEDs on a weak supply, dimmed by the user, then a power cut | Brightness isn't stored, so the lamp starts at full. If that browns out, it can loop. A brownout sets the crash count to 0, so the guard never acts | A stronger supply, or unplugging LEDs | **Can lock out**; depends on the supply |
| 9 | C6 | An LED output on GPIO 9 | A strip that pulls it low at power-on starts the chip in download mode | Disconnecting the strip | **Can lock out**; depends on the wiring |
| 10 | C6, C3 | A crash on the older USB layout (every C3, and C6 lamps never moved to the update layout) | No loader to hand over to: it restarts for ever | USB | **Can lock out**; no such effect known |
| 11 | C6 | Too little memory at start-up for Bluetooth, on a lamp without Wi-Fi | The boot goes on without Bluetooth and only logs it | USB | Looks safe (`led_capacity`, `boot_heap_budget_test`) |
| 12 | C6 | An LED output on GPIO 12, 13, 18 or 19 | 12 and 13 take away USB. The board file lists 18 and 19 as flash pins | Change it back, if the lamp still runs | Unclear for 18 and 19; needs a board test |
| 13 | all | An effect that never ends | The effect VM has an instruction budget | Send another effect | Looks safe |
| 14 | C6, P4 | A driver using pins | Link, Ethernet, USB, flash and LED pins are refused | - | Looks safe |
| 15 | C6 | Wi-Fi set to offline | Bluetooth stays on | Bluetooth | Looks safe |
| 16 | C6 | A wrong Wi-Fi password | Stored only once the network gave an address | Bluetooth | Proven (`improv_wrong_password`) |
| 17 | C6, P4 | An update that crashes or hangs | Rolled back by the bootloader | Automatic | Proven on the C6 (`ota_gate`) |
| 18 | C6, P4 | A damaged file system | Reformatted at boot. Wi-Fi details are kept elsewhere | Automatic | Looks safe |
| 19 | C6, P4 | Schedules, loops, power, transitions, colours, names, maps | They change what plays, not the radio. A crash in one of them is row 3, 4, 5 or 10 | - | Looks safe |
| 20 | C6, P4 | Mesh: joining, leaving, a lost admin key | The lamp still answers directly | Wi-Fi or Bluetooth | Looks safe |
| 21 | MAX | Any setting | Wi-Fi set-up over Bluetooth is a service of its own. A failed update returns to the old system | Bluetooth | Updates proven (`max_ota_gate`); settings look safe |

Not a setting, but the same result: a P4 whose C6 is dead or runs foreign firmware.

## What exists already

- **C6 crash guard** (`ota_app.cpp`, `firmware/ota/src/boot.rs`): three crash restarts in a row,
  each within 60 s, hand over to the loader. The count survives a restart but not a power cut.
- **Boot mark** (`boot_mark.h`): how far the last boot got.
- **Rollback** of a new version that doesn't prove itself, on the C6 update layout, P4 and MAX.
- **Missing:** a guard on the P4 and on the older layout, and any guard for a boot that doesn't
  crash but isn't reachable. The guard also never questions the stored settings.

Safe start extends the crash guard. It doesn't add a second one.

## Safe start

One module: `firmware/player_app/safe_start.h` (pure, host-tested) and `safe_start.cpp`. Firmware
1.19.6 uses it first, on the P4.

### What counts as a failed start

- A crash or watchdog restart within 60 s of boot. As today, but on every board.
- 90 s after boot, the lamp hasn't had a way out:
  - P4: no HELLO from the C6 since boot;
  - C6 and C3: the Bluetooth controller didn't start, and the lamp has no address on a network. A
    healthy lamp's Bluetooth is up whatever the router does.

In the second case the lamp restarts itself. The count goes back to 0 after 60 s with the way out
up and frames rendering, not as soon as the link comes up. A way out that is lost later in a start
doesn't count: a running show is never restarted for it.

**Never counted**, because the lamp is healthy: the router is off or out of range, no address,
nobody connected, a phone connected (advertising stops then), a C6 being updated by its P4, a
planned restart, a power cut.

### What happens

1. **Three failed starts in a row:** the next one is a safe start.
2. **A safe start leaves off** the large LED buffers, stored LED pins, Ethernet and network
   outputs, tracker, drivers, the map, the stored effect, kiosk show, loops, schedules and the mesh.
   Bluetooth, Wi-Fi and updates run. Nothing stored changes: Wi-Fi details, name, map, effects and
   settings stay. The LEDs stay dark.
3. **It works:** the settings were the cause. The lamp stores a hash of them (`safe_cfg`). While it
   matches, later starts are safe starts too, also after a power cut. Changing one of the settings
   restarts the lamp normally, and the count begins again.
4. **It fails too** (no way out once, or three crashes): the settings weren't the cause.
   - C6 with a loader: hand over to it, as today.
   - P4 and the older layout: normal starts until the next power-up, so the lights play.

Trying the safe start before the loader closes rows 4 and 5. A crash loop then ends in the app,
which has Bluetooth, and not in the loader, which hasn't.

A locked kiosk stays locked in a safe start.

### What the app says

`Welcome.safe_start` (field 19) carries `reason` (`NO_FRONT_END`, `CRASH_LOOP`), `off` (a list of
words) and `failed_starts`. The lamp's page shows a banner, for example:

> This lamp couldn't start with its settings, so it started without Ethernet and with fewer LEDs.
> Your settings are saved. Lower the LED count or turn Ethernet off, and it restarts normally.

A button opens the setting. The agent's `list_players` says the same.

### Cost

About 16 bytes of kept memory and one stored key. The code size is still to be measured. Nothing
runs in the frame.

## Refuse at the source

- **P4 pins:** the player refuses LED outputs on 6, 14-19, 24, 25 and 54, whatever Ethernet's
  state. Boot replaces such a stored pin with the default. The app stops offering them.
- **C6 pins:** the same for 9, 12 and 13, and for 18 and 19 on boards where they carry the flash.
- **Memory:** a count that leaves no room for the lamp's way out is refused, naming the number
  that fits. A host test goes through every allowed combination against the memory budget.

## Depends on the hardware

Rows 8 and 9 aren't safe-start cases: the settings are fine, the supply or the wiring isn't. No code
yet. What the lamp can do about them:

- **A weak supply (row 8).** The chip knows when it restarted because the voltage sagged. After
  three of those within a minute of boot, it can start at 20 % brightness, keep the stored effect
  and say why in the app. It can also start Bluetooth before the first bright frame, and fade the
  light in over a second. It can't tell a weak supply from somebody pulling the plug if the
  voltage just goes away, so it must not count those.
- **A strip on GPIO 9 (row 9).** The chip reads that pin before any of our code runs, so the lamp
  can't notice or repair it. It can only prevent it: refuse GPIO 9 for a new LED output, and warn
  in the app when an old configuration still uses it. A resistor to 3.3 V on the pin avoids it in
  new wiring. Switching the lamp off and on can start it normally if the strip doesn't pull the
  pin low every time.

## A way into the update loader: the rescue network

For row 6. Owner decision D-978 (2026-12-27): a rescue network, signed firmware only.

- **When:** only in the loader, and only after 5 minutes without an address. The loader then takes
  turns: 2 minutes looking for the stored network, 1 minute for the rescue network.
- **What:** a WPA2 network with one fixed, published name and password on 2.4 GHz. Any phone's
  hotspot or spare router can provide it. It is never stored: once the lamp is updated, it goes back
  to its own settings.
- **What it opens:** what the loader offers on the home network, and no more. It installs only
  signed firmware, and not an older one unless the update allows it. It never gives out the
  stored Wi-Fi details. Someone nearby could offer the network to a lamp that is already stuck in
  its loader, and could then only install genuine firmware or keep it busy.
- **To check on real phones:** an iPhone's hotspot is named after the phone, so it has to be renamed
  for this, and needs "Maximize Compatibility" for 2.4 GHz. The app must also reach the lamp from
  the phone that provides the hotspot. If it can't, the instructions need a second device.

## A forgotten kiosk password: the power rhythm

For row 7. Owner decision D-979 (2026-12-27): on by default, with a switch in the kiosk settings
for public places. When it is switched off, the app warns that a forgotten password then needs a
USB cable.

**The rhythm:** the lamp has been on for at least a minute. Then switch it on for a **short** time
twice, a **long** time twice, short twice, long twice, and leave it on. Short is about 4 seconds
(2 to 5 count), long about 15 (10 to 20 count). It takes about two minutes. The lamp blinks three
times, and the kiosk lock is off. Nothing else changes: password, visitors' list, show and settings
stay, and the kiosk can be locked again in the app.

**How it is counted:** by the lamp's own running time. The step reached is stored in flash, because a
power cut clears everything else. Only a lamp with a locked kiosk and the switch on writes it: at
most three small writes per power-up.

**What cancels it:** any other length, a restart that wasn't a power-up, and a restart that the chip
reports as a voltage drop. It can then only start again after the lamp has run for a minute.

**It doesn't count as a failed start.** Safe start sets its count to 0 at every power-up, so the
rhythm, or any quick switching, can never cause a safe start.

**The odds of a flaky supply doing it by accident**, per time that the power starts to flap after a
good minute:

| Supply | Eight steps right by accident |
| --- | --- |
| Restarts at a steady interval, give or take 10 % | practically never: no single interval is both short and long |
| Steady, give or take 30 % | 1 in 3.6 million at the worst interval |
| Steady, give or take 50 % | 1 in 140,000 at the worst interval |
| Fully random on-times, with the worst average (8.7 s) | 1 in 158,000 |

At the worst average, with one flapping spell every hour, day and night, that is once in about 18
years. The numbers assume that each on-time is independent. For comparison, five equal short steps
would be 1 in 273 at the worst average, and a supply that restarts every 3 seconds would do it
every time. That is why the rhythm has two lengths.

Anyone who can reach the plug and knows the rhythm can unlock the lamp. That is the price of
rescue without USB, and the reason for the switch.

## Proof on boards

`safe_start_gate` runs on a C6, a P4 + C6 and a C3. The test image has a console command that arms
one fault. It stays armed over restarts and is tied to one setting, like a real one.

| Fault | Expected |
| --- | --- |
| A crash at each boot step after the guard | Safe start after three; reachable over Bluetooth and Wi-Fi |
| A crash 5 s after the stored effect starts | As above; sending another effect ends it |
| A task hangs until the watchdog | As above |
| P4: the LED buffers take the link's memory | As above; lowering the count ends it |
| P4: a stored LED pin on the link or the C6's reset | Normal start on the default pin; a new request is refused |
| The Bluetooth controller doesn't start, no Wi-Fi stored | Safe start |
| The fault also hits the safe start | C6: the loader. P4 and C3: normal starts, no more forced restarts |
| The kept count is cleared (as by a power cut) | Safe start once the lamp stays on for about four minutes |

Each time, the lamp must come back **by itself**, without USB. The test compares Wi-Fi details,
name, map, effects and settings with those before, corrects the setting over Bluetooth, and
expects a normal start.

**It must never trigger** on a healthy lamp. The same test checks this with the router off for 10
minutes, offline mode, ten quick power cuts, a phone connected from the first second, a C6 update,
and a crash after 5 minutes. In CI, every other board test also fails if a lamp reports a safe
start nobody asked for.

## Order of work

1. P4: safe start, the refused pins and the memory check (firmware 1.19.6).
2. `main`: the same module on the C6 and C3, ahead of the loader; the app's banner; the gate.
3. The weak supply and the C6's pins.
4. The rescue network in the loader, as its own PR after safe start on `main`.
5. The power rhythm, as its own PR after that.
