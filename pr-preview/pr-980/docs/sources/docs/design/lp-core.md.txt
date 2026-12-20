# The ESP32-C6's second core: what the LP core can and can't take

Status: study, measured on HITL hardware (2026-12-17). No product change.
Tools: `//firmware/lpcore` (an LP-core bench image) and
`//pi/hitl/harness:sensor_cost_bench` (the sensor core's HP-core cost).

## 1. The question and the short answer

The question was whether the player uses "the C6's two cores", with one of them
meant to run sensor fusion and the driver VM for QWIIC modules, and spare cycles
going to FX.

**The C6 has one application core.** The "second core" is the **LP (low-power)
core**:

| | HP core | LP core |
|---|---|---|
| ISA | RV32IMAC, **no FPU** | RV32IMAC, no FPU |
| Clock | 160 MHz | LP_FAST clock: RC_FAST (~17.5 MHz nominal, **16.4 MHz measured**), or XTAL/2 = 20 MHz |
| Memory | 512 KB HP SRAM + flash (cached) | **16 KB LP SRAM**; HP SRAM and peripherals while the HP system is awake; **no flash** |
| Peripherals | everything | LP I2C (GPIO 6/7, the sensor core's default pins), LP UART, LP IO, LP timer |
| Boots at | (bootloader) | LP SRAM base + 0x80, after a 0x80-byte vector table (the C6 has no LP ROM) |

Nothing in the firmware uses the LP core today. The answers, with the numbers in
§3 to §5:

- **Sensor fusion on the LP core works, but is not worth shipping.** It is
  bit-exact and fits, but it frees about 3% of the HP core. That 3% runs at
  priority 5, below render, so it never cost a frame. It would cost about 10 KB
  of heap, because the LP SRAM is HP heap today.
- **The driver VM cannot run on the LP core.** `fx_vm` is 66.6 KB of code and
  the LP core has 16 KB and no flash access.
- **FX on the LP core is not worth it.** The best case is a hand-written native
  kernel that is 5.8% faster. Real effects run through the VM or JIT, which can't
  run there.
- One real cost turned up on the HP side: a driver-VM IMU only gets **33 Hz of
  its 100 Hz** under a heavy effect (§4.3). The LP core is not the fix for that.

## 2. What the LP core would cost: LP SRAM is HP heap

The prebuilt Arduino libs are built with `CONFIG_ULP_COPROC_ENABLED` unset:

- There is no `libulp`, no `ulp_lp_core_*` loader and no LP runtime (startup,
  `lp_core_i2c`, linker script).
- `CONFIG_ESP_SYSTEM_ALLOW_RTC_FAST_MEM_AS_HEAP=y` hands the LP SRAM to the HP
  heap allocator. The netstack image's LP SRAM is 36 B of `RTC_NOINIT` (crash
  counters, the clock carry), then **16,308 B of `RTCRAM` heap**
  (`_rtc_force_slow_end` to `_rtc_reserved_start`). The C6 heap port gives that
  region `MALLOC_CAP_DEFAULT | INTERNAL | 8BIT` at medium priority, so it is
  ordinary heap.

So every byte an LP program occupies is a byte of HP heap, on a device whose
worst-case free heap is 25 to 34 KB (§4).

The LP core needs only HAL register writes, so the bench does without IDF's ULP
component:

- The LP program is a bare-metal Rust `no_std` binary
  (`firmware/lpcore/lp_main.rs`) with its own vector table and reset stub,
  linked at `0x50000000` (`lp.ld`).
- `lp_image_gen.py` flattens its `PT_LOAD` segments into a C array.
- `bench_main.cpp` zeroes the reserve, copies the image and starts the core with
  `hal/lp_core_ll.h`: wake source HP_CPU, stall and reset at sleep, then
  `hp_trigger_lp`.
- The HP image's own LP SRAM use moves above the reserve through a `memory.ld`
  override (`//firmware/lpcore:bench_ld`, passed with
  `--@embedded//ld:esp32c6_sections_override`). The RTC heap shrinks by exactly
  the reserve. The bench refuses to start the LP core if `_rtc_text_start` is
  below the reserve.

HP and LP share a mailbox in the last 64 B of the reserve. Both sides access it
with `volatile` and a `fence`. Neither core caches SRAM, so that is enough.

## 3. LP-core bench (`//firmware/lpcore:lp_bench_flashbundle`)

Both cores run the **same Rust** (`kernels.rs`):

- The sensor core's full per-sample path: `Hub::ingest` (scaling, calibration,
  rest learning, Mahony, gestures) plus a `snapshot()`, fed a deterministic
  synthetic MPU-6050 stream.
- `plasma.fx`'s native f32 twin from `fx_perf_bench`: the VM's own LUT `sinf`
  and `sqrtf`, compiler-builtins soft-float.

The HP core runs each kernel from the HP image, and the LP core runs it from the
LP image. Each result is an FNV hash over every output bit.

Measured on rig-5 (c6-70dba8) with fat LTO and `opt-level=s` for the LP image. A
rerun on rig-1 matched to within 1%, apart from the HP integer loop (14.1 M
cycles there: flash-cache placement).

| | HP | LP | ratio |
|---|---|---|---|
| Integer loop, 2 M iterations | 16.1 M cyc, 100.7 ms | 22.6 M cyc, 1,381 ms (**16.4 MHz**) | **13.7× slower** (15.7× on rig-1; a lower clock *and* 1.4× the CPI) |
| Fusion, per sample (400 samples) | **19,230 cyc = 120 µs** | 34,850 cyc = **2.13 ms** | 17.7×; **bit-exact** (hash `a69a0fc6` on both) |
| Plasma, 512 LEDs (LP writes into HP SRAM) | 19.8 ms (38.6 µs/LED) | 333 ms (651 µs/LED) | **16.9× slower**; bit-exact |
| Plasma split: LP 28 LEDs + HP 484 LEDs, concurrently | | | frame 18.6 ms vs 19.8 ms: **5.8% faster**, bit-exact |
| HP plasma while the LP core spins | 19.7 ms | | no measurable bus contention |

Image sizes (`size -A`, LP SRAM incl. the vector table):

| LP image | Bytes |
|---|---|
| Fusion only (`Hub` + soft-float + mailbox loop) | **12,642** |
| Plasma kernel only | 5,008 (3.9 KB code + 1 KB `SINF_LUT`) |
| Both | 15,384 (leaves ~420 B of stack in the 15.5 KB reserve: too small) |
| `fx_vm` in the HP image (`nm -S`) | **66,593** (`run()` alone 34 KB) |
| sensor + sensor_ffi + driver_ffi in the HP image | 29,173 |

**Bit-exactness is free.** The HP core has no FPU either. Both cores run the same
compiler-builtins IEEE soft-float (RV32IMAC has no FMA to contract), so
fixed-point Mahony is not needed: the f32 code gives identical bits.

## 4. The sensor core's cost on the HP core today (`sensor_cost_bench`)

No HITL DUT has an IMU, so a bench build of the netstack player provides one:
`--per_file_copt=firmware/player_app/sensor_bus.cpp@-DLM_SENSOR_SIM`.

- `sensor_bus.cpp` swaps the bus ops for a register-file MPU-6050 at 0x68:
  WHO_AM_I, DEVICE_RESET, config read-back, a 100 Hz 1 KB FIFO and the data
  registers.
- Each transaction **blocks** for a 400 kHz bus's time:
  30 µs + (bytes + 2) × 22.5 µs, on a semaphore that an esp_timer gives. The CPU
  stays free, as it does with the interrupt-driven `i2c_master`.
- The sensor task logs its CPU per poll with those waits excluded (the
  `[sensor-sim]` line).

The harness reserves a rig and provisions it like the other harnesses. It then
runs a **300-LED plasma**: 35 fps, frame ≈ 3.3 M cycles of a 4.57 M budget, so
about 73% of the core. It takes five 4-second FULL perf windows per phase. The
baseline is the plain netstack image (no IMU).

### 4.1 Native IMU path (sensor task, priority 5, FIFO drain every 20 ms)

| | No sensor (plain) | Simulated IMU |
|---|---|---|
| Render frame cycles min (5 windows) | 3.19 to 3.21 M | 3.20 to 3.21 M |
| Render frame cycles mean | 3.27 to 3.31 M | 3.30 to 3.33 M (**+0.9%, within window noise**) |
| Overruns / dropped | 0 / 0 | 0 / 0 |
| IMU rate | | **99.9 Hz, 0 FIFO overflows** |
| `Hub::ingest` (device cycle counter, `cyc=` min) | | **15.4 k cycles** (≈ 96 µs) |
| Sensor-task CPU per 2-sample drain, bus waits excluded | | min 79 k (render idle) to 99 k (under render) |
| Share of the HP core | | **≈ 2.5 to 3.1%** (floor; the mean, 4.4 to 5.8%, includes preemption by render) |
| Free heap / min free | 33,988 / 29,360 | 29,836 / 25,204 (**−4.2 KB**: task stack + TCB) |

Render runs at priority 10 and the sensor task at 5. The sensor task only gets
render's idle time, and the 1 KB FIFO absorbs the gaps (0 overflows at 73% render
load). So the native sensor core does not cost frames. The LP core would free its
~3%, which is idle time today.

### 4.2 What LP-core fusion would trade

- **HP CPU freed:** ~3%, all of it below render priority. No frame-rate or
  frame-time change is expected, because §4.1 measured none.
- **LP load:** 100 Hz × 2.13 ms = 21% of the LP core for fusion. An LP I2C driver
  and FIFO drain come on top (not built; no rig has an IMU).
- **Heap:**
  - Cost: about 13.5 to 14 KB of LP SRAM leaves the HP heap (a 12.6 KB image
    plus stack, before any LP I2C driver).
  - Saving: about 4.2 KB, because the sensor task and the HP i2c objects go away.
  - Net: **about −10 KB of heap on every image**. The reserve is a link-time
    layout, so lamps without an IMU pay it too.
- **Complexity:** the hub state (calibration commands and NVS persist, mount
  extrinsic, gestures, the snapshot seqlock) moves behind a cross-core mailbox.
- **Power:** none. The lamp never sleeps while effects run. The LP core's real
  use is wake-on-motion with the HP core in deep sleep, which is a separate
  feature.

**Verdict: don't move fusion.**

### 4.3 Driver-VM IMU path (`mpu6050.fx`, `feed_imu`, 10 ms interval)

| | Simulated IMU |
|---|---|
| IMU samples delivered | **32.9 Hz of 100** |
| Poll cycles mean / max (wall, including 6 bus transactions) | 75.9 k / 184 k |
| Schedule lateness (`jitter_us_max`) | **59 ms** |
| Render frame mean / min | unchanged (3.27 to 3.32 M / 3.20 to 3.21 M) |
| Heap | 6,480 B driver slot (free 27,060 / min 23,300) |

The driver polls on the loop task, with a **try-lock** of the player mutex. Render
holds that mutex for about 21 ms of every 28 ms frame, so about two of every three
due polls find it taken and skip. This is lock contention, not CPU. It is why the
sensor-core doc keeps IMUs native.

For the slow QWIIC parts the driver VM is meant for (touch, light, temperature,
RTC), 30 Hz under a heavy effect is fine. The LP core can't run the VM to fix it
anyway (66.6 KB). The HP-side fix would be:

- a driver task with its own bus lock;
- a per-VM owner check on `fx_vm`'s global `POLL_BUS`, so a concurrent render VM
  can never reach the bus;
- the player mutex taken only to publish the exports.

**Fixed in #929** (stacked on this study): the driver polls on its own task
(priority 11, 3,328 B stack, alive only while a driver is loaded) under a driver
lock and a bus lock. Exports are staged and published under the player mutex at
render's frame start; `feed_imu` samples queue for the loop task, which fuses
them in idle time. Same bench; the native phase of the same run (unit c6-ca3a70)
is the baseline, and the "before" column is this study's run (c6-70dba8):

| | Native IMU | Driver VM, loop-task try-lock (before) | Driver VM, own task (#929) |
|---|---|---|---|
| IMU samples delivered | 100.0 Hz | 32.9 Hz | **100.0 Hz** |
| Schedule lateness (`jitter_us_max`) | | 59 ms | **1.7 ms** |
| Render fps / overruns (5 windows) | 35 / 1 | 35 / 1 | **35 / 0** |
| Render frame min (5 windows) | 3.20 to 3.22 M | 3.20 to 3.21 M | 3.30 to 3.35 M (**+3.8%**) |
| Render frame mean | 3.29 to 3.36 M | 3.27 to 3.32 M | 3.43 to 3.47 M (**+3.9%**) |
| Driver task CPU per poll (bus waits excluded) | | | 32 k cycles (2.0% of the core) |
| Free heap / min free | 29,688 / 25,056 | 27,060 / 23,300 | 22,556 / 18,808 |

- **The frame cost** is the price of sampling on time: render's frames are
  ~21 ms bursts and a 100 Hz register-polling driver must interrupt them. That is
  6 short wakes per poll, one per transaction. The task's own 2.0% plus the
  switches come to +4% of render's frame time. The simulated bus adds an esp_timer
  task hop per transaction that the real `i2c_master` ISR doesn't, so hardware
  should cost somewhat less. A slow QWIIC driver (1 to 2 transactions at 10 to
  20 Hz) costs a small fraction of this.
- A first version also ran the fusion on the driver task: 100 Hz, but +7 to 10%
  frame cycles and the autoscaler dropped to 30 fps. Deferring `Hub::ingest` to
  the loop task removed about half of the cost.
- **Heap** while the driver runs: −4.5 KB against the loop-task version (the task
  stack + TCB, the locks, a 528 B larger slot for the stage and the sample ring).
  With no driver loaded: about −150 B (the bus lock).
- Native stays the recommendation for IMUs: FIFO, exact dt, no frame cost.

### 4.4 Does the bus block the core? (owner question on #929)

**No: the transfer is interrupt-driven and the calling task sleeps.**

- **Source (IDF release/v5.5, the Arduino libs' IDF):** `esp_driver_i2c/i2c_master.c`.
  - A synchronous transfer loads the whole transaction into the controller: the 8
    command registers and the 32-byte FIFO, which hold an MPU-6050 burst.
  - It starts the hardware, then blocks in
    `xQueueReceive(event_queue, ...)` in `s_i2c_send_commands` until the
    end-of-transfer ISR posts `I2C_EVENT_DONE`. The scheduler runs other tasks
    meanwhile.
  - The only spin is after a NACK: it waits for the STOP to finish
    (`while (i2c_ll_is_bus_busy)`), a few bit times.
- **DMA isn't available.** The C6's GDMA serves SPI2, UHCI, I2S, AES, SHA, ADC and
  PARLIO (`soc/esp32c6/include/soc/gdma_channel.h`); no I2C. The I2C controller
  works from its FIFO and command list.
- **The async mode wouldn't help.** `i2c_master`'s async (`trans_queue_depth`)
  mode queues transactions and completes them from the ISR, but:
  - it busy-waits for the bus to go idle before each queued transaction
    (`s_i2c_send_command_async`, partly in ISR context);
  - a VM driver needs each read's value before its next op, so there is nothing
    to overlap.
- **Measured on HITL (c6-107950, real controller at 400 kHz, ACK check off, no
  device needed):**
  - A priority-5 task did back-to-back 16-byte register reads (446 µs each).
  - A priority-3 spinner kept **86.3%** of its idle rate in all 3 rounds of
    300 ms.
  - So the core is free during transfers. The 13.7% it loses is the driver's
    per-transaction CPU: ~61 µs, **~10 k cycles** of setup, ISR and two
    context switches.

**The frame cost on the real bus.** `sensor_cost_bench` with the simulated
register file answering over real `i2c_master` transfers
(`-DLM_SENSOR_SIM -DLM_SENSOR_SIM_HWBUS`):

| Run | Render frame mean / min | fps |
|---|---|---|
| esp_timer stand-in (§4.3) | +4.0% / +3.8% | 35 |
| real bus, c6-711f48 (5 windows) | **+8.4% / +6.8%** | 35 → 30 in 3 of 5 windows |
| real bus, c6-107950 (3 windows) | +7.5% / +7.6% | 30 |

- In all runs: 100 Hz, ≤ 1.9 ms lateness, 0 overruns.
- **Where it goes.** The driver task's own CPU is 36 to 37 k cycles per poll.
  On top of that, each of the 6 transactions costs ~10 k cycles inside
  `i2c_master`. That makes ~95 k cycles per poll, 6% of the core at 100 Hz,
  plus cache refills in render after each preemption.
- **The core never waits on the bus.** What costs is the number of
  transactions: a 100 Hz driver that reads 6 registers one at a time.
- **The lever is fewer transactions.**
  - A burst-read intrinsic (one 14-byte read per MPU-6050 sample, 6 → 1)
    removes ~5 × 10 k cycles per poll and 5 of the 6 preemptions.
  - Alternatively, a lean register-level ISR driver in place of `i2c_master`.
    That replaces the bus driver under the RTC and the native IMU too, and no
    rig has an I2C device to validate it on.
  - Slow QWIIC drivers (1 to 2 transactions at 10 to 20 Hz) cost ~0.1 to 0.3%
    either way.

### 4.5 One transaction per sample: `i2c_prefetch` (D-864)

- **What.** `i2c_prefetch(addr, reg, n)` reads registers `reg..reg+n` (n ≤ 32,
  the FIFO) in one transaction. The poll's `i2c_read*` of those registers are
  answered from that window. The MPU-6050 driver prefetches 0x3B..0x48 (14
  bytes), so a sample is **1 transaction instead of 6**.
- **No VM opcode.** The compiler emits an `I2cWrite` of `[reg, n]` to the
  pseudo device `0x80 + addr`; the driver host (`DrvBus`) does the read and
  keeps the window for the rest of the poll.
- **Why not an opcode.** A burst opcode (`I2cReadBurst`, one transaction into a
  state array) was built first. Every variant of its arm in `fx_vm::run`
  slowed render with **no driver loaded**, because `run` (34 KB) is pinned
  first in flash and its internal layout decides the frame's cache refills
  (`ld/esp32c6_iram_to_flash.txt`). Native-phase frame on c6-107950, same
  effect:

  | fx_vm | Native frame mean | fps |
  |---|---|---|
  | unchanged (this PR's other changes) | 3.30 M | 35 |
  | burst arm + helper | 3.61 M (+9%) | 30 |
  | arm only, helper unused | 3.56 M (+8%) | 35 |
  | arm, helper decoding its own operands | 3.75 M (+14%) | 30 |
  | arm, helper outside the pinned glob | 3.74 M (+13%) | 30 |

  With the prefetch, `run` keeps its address and size byte for byte.
- **Measured (real bus, same unit c6-70dba8, same firmware, 5 windows each;
  only the driver source differs):**

  | Driver | Transactions / poll | Render frame mean / min | fps (5 windows) |
  |---|---|---|---|
  | 6 × `i2c_read16s` | 6 | +8.9% / +8.0% | 30 ×5 |
  | `i2c_prefetch` + 6 × `i2c_read16s` | 1 | **+6.0% / +4.9%** | 35 ×4, 30 ×1 |
  | same, an earlier run on that unit | 1 | +8.1% / +5.4% | 35 ×4, 30 ×1 |

  Native-phase frames 3.28 to 3.32 M (35 fps) in all three: render without a
  driver is unchanged. 100 Hz, ≤ 1.8 ms lateness, 0 bus errors.
- **The ≤ 2% target is not met.** The prefetch removes 5 transactions (~50 k
  cycles of `i2c_master` CPU and 5 of 6 wakes per poll) but only 2 to 3 points
  of frame cost.
- **Where a poll's cycles go now** (`[drv-prof]`, real bus, per poll): the
  14-byte transfer is ~88 k cycles of wall time, during which the task sleeps.
  The task's own CPU is ~32 k: the VM ~20 k, staging ~6 k, the bus layer ~5 k.
  Polled again at once (warm cache), the VM takes 8 k and staging 1.4 k: most
  of the remaining cost is flash-cache refills after render evicted the driver
  path, not instructions. Render then refills its own lines after each poll.
- **What would get to ≤ 2%** (not built; decision for the owner):
  - Poll half as often with the same samples: read the MPU-6050 FIFO at 50 Hz
    and feed both samples to the fusion. Built and measured in §4.6: fps
    holds at 35, but the frame cost only drops ~1 point, because a FIFO poll
    costs twice the CPU.
  - Keep the driver path's host code in IRAM (~5 KB of `lm_drv_poll`, the bus
    layer and the task loop). IRAM comes out of the heap, and the interpreter
    itself (34 KB) would still run from flash.
  - Or accept it: the native IMU driver stays the default for the MPU-6050 at
    no frame cost, and slow QWIIC drivers cost ~0.1 to 0.3%.

### 4.6 Two samples per poll: the MPU-6050 FIFO at 50 Hz (D-869)

The cost in §4.5 is per poll, not per byte: a poll's wakes and the flash-cache
refills on both sides of it. So a fused-poll variant of the VM MPU-6050 driver
(`mpu6050_fifo.fx`) polls at 20 ms and drains the IMU's FIFO, which keeps
sampling at 100 Hz. The owner made it the driver author's choice (D-869): the
10 ms driver stays the default example, and the primitives (FIFO prefetch,
batched `feed_imu`, the poll interval) are open to any driver.

- Each poll reads FIFO_COUNT (2 bytes), then one 24-byte `i2c_prefetch` of
  FIFO_R_W: 2 frames of accel + gyro. That is 2 transactions per 2 samples,
  the same as the native driver's drain.
- It takes up to 3 frames when 3 are waiting (a late poll, or an IMU clock a
  little fast), so a backlog shrinks instead of growing. An overflowed or
  misaligned FIFO is reset.
- `feed_imu` takes the batch: `imu_raw_*` (newest), `imu_raw_*_1` / `_2`
  (older) and `imu_fifo` = (count, sample period). They are queued oldest
  first, each one period before the next, so the fusion still steps at 10 ms.
- The driver's `.fxb` is ~1.1 KB (eight exports' names), so the driver buffer
  grows from 1 to 1.5 KiB: +512 B of heap while a driver runs.

**Measured** (one reservation, unit c6-70dba8, real-bus sim image, 300-LED plasma,
5 × 4 s windows per phase; render frame cycles vs the native phases):

| Phase (same session, in this order) | Poll | Bus ops / poll | Driver CPU / poll | Driver CPU, % of core | Frame mean / min vs native | fps (5 windows) |
|---|---|---|---|---|---|---|
| native | - | - | - | - | 3.318 M / 3.210 M | 35 ×5 |
| FIFO, 2 samples per poll | 20 ms | 2 | 87 k | 2.7% | **+6.3% / +3.6%** | **35 ×5** |
| prefetch, 1 sample per poll (#929) | 10 ms | 1 | 43 k | 2.7% | +6.8% / +5.0% | 35 ×1, 30 ×4 |
| FIFO again | 20 ms | 2 | 87 k | 2.7% | **+5.5% / +4.9%** | **35 ×5** |
| native again | - | - | - | - | 3.280 M / 3.198 M | 35 ×5 |

All three driver phases: 100 Hz into the fusion, 0 bus errors, 0 FIFO
overflows, ≤ 2 ms lateness. The prefetch driver's earlier run on this unit
(§4.5) was +6.0% / +4.9% with 35 fps in 4 of 5 windows.

- **fps holds at 35** in all 10 FIFO windows, against 5 of 10 for the prefetch
  driver over its two sessions.
- **The frame cost barely moves**: about 0.5 to 1.3 points of the mean, not
  the ~3% D-869 estimated. The ≤ 2% target is still not met.
- **Why:** the driver's CPU per second did not drop. A FIFO poll costs about
  twice a prefetch poll (87 k against 43 k cycles: 2 transactions, 136 VM
  instructions against 52, 8 exports staged against 3), so half the polls cost
  the same 2.7% of the core. What halved is the number of times the driver
  task preempts render and evicts its cache lines. That is the ~1 point gained,
  and probably the steadier fps.
- So the remaining cost is about **2.7 points of driver CPU** (mostly cold
  flash-cache misses in the VM and the bus layer) **plus ~3 points of render
  refills** after each poll.

**Latency.** Data stays at 100 Hz, but it reaches the fusion in pairs:

- An IMU sample now waits for the next 20 ms poll instead of the next 10 ms
  one: **+5 ms on average, +10 ms worst case** before the fusion sees it.
- The fused attitude updates 50 times a second instead of 100. Render runs at
  30 to 35 fps (one frame every 29 to 33 ms), so an effect still sees a new
  attitude almost every frame. A fast gesture shows up at most one 20 ms poll
  later.
- Timestamps: the newest frame is stamped with the poll time and the older one
  10 ms before it. The true sample time is up to 10 ms before the poll, the
  same approximation as before (a register read was stamped with the poll time
  too). dt between samples is the IMU's 10 ms.

**Cache lock (D-841).** D-841's option (a) locks the frame's working set in
the flash cache after each effect load (`Cache_Lock_Addr`). It is approved but
not landed (it waits on a soak). The two changes interact like this:

- The lock protects render's lines from the driver task's evictions, which is
  the render-side half of the cost here. With it, a poll should no longer cost
  render a refill.
- It does not make the driver's own path warm. Locked lines leave fewer ways
  for everything else, so the driver's own cold misses stay the same or rise a
  little. That cost lands on the driver task, not on render.
- Polling half as often halves those refills either way. The two are
  complementary: FIFO batching cuts the number of poll-time eviction events,
  and the lock cuts what each event costs render.
- Expected together: about the driver's own 2.7% of CPU plus a small residual,
  so ~3%, not ≤ 2%. Getting below that means cutting the driver's CPU: its
  host path in IRAM (D-869's second option), or fewer VM instructions per
  sample.
- Measure again once the lock lands. If it removes most of the render-side
  cost, 10 ms polling of the data registers may be close enough to keep the
  lower latency.

## 5. FX on the LP core

- **A real effect can't run there.** Effects run through the VM (66.6 KB, mostly
  in flash), the RV32 JIT (code in HP IRAM that calls into flash helpers) or AOT
  images (flash). The LP core can't fetch from flash, and 16 KB holds no VM.
- **Even a native kernel gains little.**
  - The LP core is 13.7 to 16.9× slower than the HP core.
  - Splitting the LEDs at the measured ratio makes the plasma frame **5.8%
    faster** (bit-exact).
  - The ceiling is 1/(1 + 16.9) ≈ 6% at the 16.4 MHz clock. Switching LP_FAST
    to XTAL/2 (20 MHz) lifts it to ≈ 7%.
- **The cost is again heap:** 5 KB of LP SRAM per kernel, per effect.

**Verdict: not worth it.**

## 6. Reproducing

```sh
# LP-core bench (radio-less image; LTO keeps the fusion image in the reserve)
bazel build -c opt --@rules_rust//rust/settings:lto=fat \
  --@embedded//ld:esp32c6_sections_override=//firmware/lpcore:bench_ld \
  //firmware/lpcore:lp_bench_flashbundle
# flash + capture the `fxpb lp ...` lines (any C6 HITL unit)
python3 tools/fx_perf/run_bench.py --bundle bazel-bin/firmware/lpcore/lp_bench_flashbundle.tar \
  --out /tmp/lp.log --seconds 60   # exits 1 on its fx_perf_bench sig verdict; read /tmp/lp.log

# Sensor-core HP cost: the simulated-IMU image, then the plain one as the baseline
bazel build -c opt '--per_file_copt=firmware/player_app/sensor_bus.cpp@-DLM_SENSOR_SIM' \
  //firmware/player_app:esp32c6_netstack_flashbundle   # copy the tar aside
bazel run //pi/hitl/harness:sensor_cost_bench -- --bundle <sim.tar> --label sim --out /tmp/sim.json
bazel run //pi/hitl/harness:sensor_cost_bench -- --bundle <plain.tar> --label plain --out /tmp/plain.json
```
