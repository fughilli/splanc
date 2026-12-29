# C6 systimer steps: why `millis()` sometimes jumps back

Status: investigated 2026-12-16 (owner D-789). The repair is #815's systimer guard. This
page records why the step is a hardware fault and not a bug in our code, what has been
ruled out, and which experiments are still open.

## Symptom

On a C6 player, `esp_timer_get_time()` (and so `millis()`, mesh time, schedules, DHCP
lease ages, the render clock) occasionally jumps backwards by up to several minutes with
no reboot. The firmware logs it as `[clock] millis() stepped -<n> ms` (#590's render-path
guard). The step persists: later readings carry on from the lower value.

## What the step looks like

- **Set bits of the esp_timer counter are cleared; none are set.** The 1 kHz diagnostic in
  #815 caught three natural faults live on c6-711f48 with the raw values. Each one cleared
  a few set bits at bit 26 or above:
  - `d3da598a2 -> c31a5d722`: bits 26, 27 and 32 cleared;
  - bits 26, 28 and 31 cleared;
  - bits 31, 28 and 26 cleared.
- **Every logged step is a whole multiple of 2^18 ticks (16.384 ms at 16 MHz).** This holds
  across every `millis() stepped` line in the retained HITL serial logs. The offsets are
  within the ±6 ms of render-frame jitter in how the step is observed:

  | Board (rig) | Steps (ms, offset from a 16.384 ms multiple) |
  |---|---|
  | c6-711f48 (rig-1) | 14 steps, from 164 (+0.2) to 322,932 (+3.4) |
  | c6-2ce684 | 1803 (+0.8), 213,888 (-5.1), 293,604 (+2.7) |
  | c6-711130 (rig-1) | 142,607 (+0.7) = 8704 x 2^18: bits 31 and 27 |
  | c6-70dba8 (rig-5) | 3228 (+0.4) = 197 x 2^18 |
  | c6-fa0324 (rig-2) | 2736 (-0.1) = 167 x 2^18 |

  - For c6-711130 and c6-70dba8, the counter value just before the step was reconstructed
    from the `[net] t=` lines. It contains every cleared bit, and the value just after
    matches the next `t=` reading to the millisecond (37,864 and 88,111).
  - The cleared bits need not be contiguous: 164 ms = 10 x 2^18 clears bits 19 and 21. So
    this is not a failed carry, which would clear a run of ones and fail to set the next
    bit up.
- **Only systimer unit 0 is hit.**
  - Unit 0 drives esp_timer and `millis()`. Unit 1 drives the FreeRTOS tick.
  - In every caught fault, unit 1 and the Wi-Fi MAC's own 1 MHz counter kept counting
    normally.
  - #815's 3 h soaks report `fixed1=0` (no repairs needed on unit 1) on every board.
- **The LOAD registers are untouched.** A software reload (`TIMER_UNIT0_LOAD`) can only set
  the counter to the `LOAD_HI/LO` value. Those registers held their old values. A reload
  could not keep the low bits as they were anyway.

## Where it happens

- **On many boards, at very different rates.**
  - c6-711f48 faults about once every 1-2.5 h of Wi-Fi traffic.
  - c6-2ce684 had 3 in 1.8 h.
  - c6-711130, c6-70dba8 and c6-fa0324 had one each in tens of hours of logs.
  - Other boards had none in about 100 h.
  - c6-711130 was the healthy control in #815: 300k transmits in 30 min gave 0 faults
    there.
- **Right after a Wi-Fi transmit from the loop task.** Every historical step directly
  follows a loopTask gratuitous ARP, ping or DHCP transmit. On c6-711f48 (fix6 TXSTORM
  diagnostic build, #815):
  - 100k gratuitous ARPs that were encrypted **and transmitted** caused one fault in
    10 min;
  - the same 100k frames encrypted but **not transmitted** caused none.

## Ruled out

| Hypothesis | Why not |
|---|---|
| A torn or non-atomic counter read (UPDATE/VALID handshake, hi/lo split, an ISR reading in between) | A bad read is a one-off. The steps persist: every later read, the unit-1 difference and #815's raw counter dumps show the counter itself changed. The read sequence (ROM `systimer_hal_get_counter_value`: UPDATE, wait VALID, read LO/HI/LO until stable) is also correct on the single-core C6. |
| Hammering the snapshot (UPDATE) | 718 M back-to-back `esp_timer_get_time()` calls in 15 min on c6-711f48, c6-711130, c6-71226c and a rig-2 board gave 0 faults. A further 2.9 billion reads also gave 0. |
| A wrap or extension counter in software | There is none. esp_timer reads the 52-bit hardware counter and divides by 16 ticks/µs, and `millis()` divides that by 1000. Nothing in the path is 18 bits wide or shifts by 18 or 26. |
| Light sleep / esp_timer advance | `CONFIG_PM` and light sleep are off. The only library caller of `esp_timer_private_set` is `sleep_modes.c` (light-sleep wake), which nothing calls. Nothing calls `esp_timer_private_advance`. Arduino's APB-frequency hook only touches esp_timer on the original ESP32. |
| Some code writes the systimer | A disassembly of every Arduino-ESP32 3.3.10 / IDF library linked into the image was checked. That includes the Wi-Fi, PHY, BT and coexistence blobs (`libpp`, `libnet80211`, `libphy`, `libbtbb`, `libble_app`, `libbt`, `libcoexist`), plus `esp_timer`, `esp_hw_support` and `esp_system`. Only `systimer_hal_init`/`deinit` (`libesp_rom`) reference the `SYSTIMER` block (0x6000A000). The PHY's PCR accesses are SAR ADC, TSENS, the PLL divider and the tick config, never `PCR_SYSTIMER_*`. Our own code (firmware/, the netstack register map at 0x600A_xxxx) never addresses 0x6000_Axxx. |
| The PHY calibration path | The same disassembly shows no PHY function writing systimer or its PCR clock/reset registers. A whole-block reset would clear every bit of both units, not a few bits of one. |

## Conclusion

The steps come from the systimer hardware: a few set flip-flops of unit 0's counter (bit 18
and up) drop to 0 at once, during the current transient of a Wi-Fi transmit. That points
to an electrical sensitivity in the chip or board, and its strength varies a lot from board
to board.

No code path can produce the pattern, and nothing in our software causes it. The
software-side fix is therefore detection and repair, not a code change at the source.

#815's guard is that fix:
- Unit 1 keeps a constant offset from unit 0, so a 1 kHz tick hook compares the two and
  reloads the damaged unit within 1 ms.
- It is not board-gated. Its 1600-tick tolerance is far below the smallest real step
  (2^18 ticks), so it covers the small steps on healthy boards too.
- `[mono] fixed0=` counts every repair, and the first two are logged with raw values, so
  the fault stays visible in every HITL log.

Tests: with the guard, a step is undone within 1 ms and never reaches a test.
`video_latency` (#878) still fails loudly, naming the step, if one ever gets through.

## Still open

These experiments would tell an on-chip fault from a supply fault on the board. They need
long single-board reservations, so they wait for idle rigs.

1. **Transmit power A/B on c6-711f48.** Run the fix6 TXSTORM stress at full power and at
   about 20 dB less (the `WIFI TXATTEN` knob from #855). The repair rate should drop if the
   PA current is what disturbs the counter.
2. **Vendor Wi-Fi stack.** Run a transmit flood through `esp_wifi_80211_tx` with no
   netstack MAC takeover. If faults remain, our transmit configuration is not the trigger.
3. **The same board on another supply.** Use a powered hub port or a bench supply to
   separate the board's power from the chip.
4. **Fleet rates from `[mono] fixed0`.** Once #815 is merged, every HITL serial log carries
   the repair count. Summing it per board gives each board's fault rate with no extra runs.
