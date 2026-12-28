# Audio: the on-board microphone → features → effect uniforms

Status: implemented and host-tested; **not yet run on hardware**. Everything marked
*(unverified)* needs the bench checklist in §8.

The microphone is an input like the IMU (docs/design/sensor-core.md): its values reach
effects as **named uniforms in the uniform pool** (§4), the app shows them live on the
board telemetry screen (§6), and every 10 ms hop also feeds the mesh beat tracker (§5),
which is a separate piece of work.

| Board | Mic | Interface | Pins | Status |
|---|---|---|---|---|
| splanc.mini rev 1 | TDK T5848 (1.8 V, via level translators) | I2S, L/R = GND | SCK IO18, WS IO19, SD IO20 | implemented (`LM_BOARD_SPLANC_MINI`) |
| C3 LED badge | TDK ICS-43434 | I2S | SCK GPIO0, WS GPIO3, SD GPIO1 | config written, commented out: the board isn't on this branch (§7) |

## 1. Code map

| Piece | Where | Runs on |
|---|---|---|
| I2S channel, capture task, console `MIC` / `MIC RAW` | `firmware/player_app/audio_i2s.cpp/.h` | capture task (prio 5) |
| Front end, FFT, features, capture clock, hop ring | `firmware/audio` (crate `ledmapper_audio`, no_std, no heap) | capture task |
| C ABI, hop drain, mesh-time stamp, beat feed, get_audio | `firmware/player_app/audio_ffi.rs` | loop task, player mutex |
| `audio_*` pool entries | `firmware/player_app/uniform_pool.rs` | render task, player mutex |
| Mesh time offset report | `firmware/player_app/mesh_ffi.rs` (`lm_mesh_time_offset`) | loop task |
| VU meter, spectrogram | `web/src/ui/screens/audioPanel.ts`, `audioTelemetryModel.ts` | app |

Same split as the IMU: a host-tested Rust core, a thin C++ hardware side, FFI, and the
loop task ingesting under the player mutex. One difference: the features are computed
on the capture task, not the loop task. Moving 32 k samples/s through the loop task
would tie the audio to render stalls. 12-float hops at 100 Hz are cheap to move.

**RAM only where there is a mic.** The whole state (`audio_ffi::Block`: the pipeline, the
hop ring, the get_audio history) is one heap block that `audio_i2s::begin` allocates on
mic boards. Every other board links stubs, and the Rust side keeps one pointer and a few
words.

## 2. Capture format

- **I2S, standard Philips mode, master, mono left slot, 32-bit slots.** The T5848 and
  the ICS-43434 both send a 24-bit two's-complement sample MSB-first, one SCK after the
  WS edge, in a 32-bit slot. Read as i32, the slot is the sample × 2⁸; the front end
  takes `slot >> 8`. If the part only has 20 significant bits (the T5848 datasheet says
  "20-bit precision"), the low bits are zero and full scale is unchanged.
  *(unverified: bit alignment, which slot carries the data, and the IDF mono-mode slot
  selection on the C6. Check with `MIC RAW`.)*
- **L/R = GND**, so the data is in the WS-low (left) slot. `slot_mask = I2S_STD_SLOT_LEFT`.
- **Capture at 32 kHz, analyse at 16 kHz.** The task brief asked for 16 kHz. The T5848
  picks its power mode from the SCK frequency, and SCK = 64 × the frame rate:
  - High-quality mode needs SCK 2.0–3.7 MHz, so at least 31.25 kHz.
  - Low-power mode needs SCK 600–800 kHz, so 9.4–12.5 kHz.
  - SCK at 16 kHz is 1.024 MHz, which is between the two modes, where the mic's
    behaviour is undefined.

  These figures are from the datasheet's (DS-000479) mode table as excerpted. The full
  PDF couldn't be fetched, so they are *unverified*.

  So the mic runs in high-quality mode at 32 kHz (SCK 2.048 MHz), and the core
  decimates 2:1 to 16 kHz with a 47-tap halfband: passband to ~6 kHz within 5 %, image
  band from 10 kHz down more than 40 dB. 16 kHz is enough: the bands stop at 8 kHz, and
  onsets live well below that. Analysing at 32 kHz would double the FFT cost for
  nothing. The ICS-43434 (SCK 0.46–3.38 MHz) can capture at 16 kHz directly; the core
  supports both rates.
- **DMA:** 4 buffers × 5 ms (160 frames × 4 B at 32 kHz = 640 B each, 2.5 KB in all).
  The task reads one buffer at a time. The queue holds 20 ms of slack before it
  overflows. An overflow (`on_recv_q_ovf`) is counted and re-anchors the capture clock.
- **Front end** (`frontend.rs`, integer):
  1. 24-bit sample, with a clip count at |x| ≥ 2²³ − 2¹².
  2. The halfband.
  3. A one-pole DC blocker (≈ 2.5 Hz): MEMS mics have a DC offset.
  4. The top 16 bits, saturating.

## 3. Features (per 10 ms hop)

Every 160 analysis samples, the last 512 (32 ms) are Hann-windowed and put through a
**512-point fixed-point real FFT**: a 256-point complex radix-2 FFT plus the split. One
pass over the 257 bins accumulates the band powers and the flux, so no spectrum is
stored.

| Feature | Definition | Range |
|---|---|---|
| `level_dbfs` | RMS of the hop, dBFS | ≤ 0 |
| `level` | `level_dbfs` through an AGC: (db − floor) / (ceil − floor). The floor follows quiet sound down fast (τ 0.2 s) and rises 1 dB/s. The ceiling attacks in ~20 ms and releases 2 dB/s. The two stay at least 24 dB apart. | 0..1 |
| `peak_dbfs`, `peak` | The hop's sample peak, and its own AGC | 0..1 |
| `band_dbfs[8]` | Band power, dBFS. A band holding all of a full-scale white noise reads 0; the bands sum to the level. | ≤ 0 |
| `bands[8]` | Each band through its own AGC, so the spectrum is whitened: a bass-heavy mix doesn't pin the top bands at 0. | 0..1 |
| `flux` | Spectral flux: the mean over bins 2..255 (62 Hz–8 kHz) of max(0, L_t[k] − L_{t−1}[k]), where L = 10·log10(\|X\|² + P0), in dB per bin. P0 is the white-noise bin power 6 dB above a tracked noise floor, so noise bins add almost nothing. | ≥ 0 |
| `low_flux` | The same over bins 2..6 (62–188 Hz, "below ~200 Hz") | ≥ 0 |
| `onset` | `flux` over its own decaying peak (τ ≈ 2 s), never scaling less than 0.5 dB/bin up to 1 | 0..1 |
| `clipped` | A sample clipped since the last hop | bool |

**Band edges (Hz):** 50, 94, 177, 333, 625, 1175, 2210, 4160, 8000. They are log-spaced
at ~0.9 octave per band. With 31.25 Hz bins the lowest band holds two bins (62.5 and
93.75 Hz). That is the coarsest band, and it's adequate for kick and bass energy.

**FFT or filterbank:** FFT. The C6 has no FPU, so either option must be integer:

- **Filterbank:** 8 biquads per sample at 16 kHz is ~128 k biquads/s, each 5 i32×i32→i64
  MACs. That is about 4 M cycles/s, and it still gives no per-bin flux.
- **FFT:** one per hop costs about the same, and the same pass yields the bands, the
  fine-grained flux (the better onset detector) and `low_flux`.

The only cost of the FFT is RAM: 2 KB of work buffers plus a 512 B previous-log
spectrum. The log spectrum is integer (`log2_q8`: count-leading-zeros plus a 256-entry
table, error < 0.012 dB). Float (soft-float) is used only for the ~40 per-hop operations.

**Gain invariance:** the flux is a difference of logs, so the same sound at −26 dB
(noise included) gives the same flux within 20 % (`flux_is_gain_invariant`). This
matters for the mesh: nodes with different gains and distances report comparable
onsets.

**Hop timestamp:** the local µs of the hop's newest sample, minus one hop. A transient
enters the window's newest edge at a Hann weight near 0, so the flux peaks on the next
hop, which holds the transient 10–20 ms back. On synthetic clicks at random phases,
the stamp's mean error is about 0 and the worst is ±8 ms (`click_times_are_recovered`).
Each hop's quantisation is ±5 ms; the beat tracker averages it out. *(unverified on
music.)*

## 4. Uniforms (the pool)

Mirrors the `imu_*` rows: an effect opts in by declaring a uniform with the pool name.
With no mic, or no hop for 0.5 s, the pool doesn't touch the uniform, so it keeps its
default or UI value. Effects preview without hardware and can be driven by hand.

| Pool name | Width | Meaning |
|---|---|---|
| `audio_level` | 1 | RMS level above the noise floor, AGC'd 0..1 |
| `audio_peak` | 1 | sample peak, AGC'd 0..1 |
| `audio_bands` | 8 | 8 log bands 50 Hz–8 kHz, each AGC'd 0..1. There's no `float[8]` uniform type: declare `uniform mat4 audio_bands;`, where `audio_bands[0]` = bands 0–3 and `audio_bands[1]` = bands 4–7. |
| `audio_onset` | 1 | onset strength 0..1 |
| `audio_bands_lo`, `audio_bands_hi` | 4 | bands 0–3 and 4–7 as vec4s. These two were added because a mat4 is awkward. |

The beat tracker registers `audio_bpm`, `audio_beat_phase`, `audio_beat` and
`audio_beat_conf` itself (§5).

```glsl
uniform float audio_level : 0.0 .. 1.0 = 0.0;
uniform float audio_onset : 0.0 .. 1.0 = 0.0;
uniform vec4  audio_bands_lo = 0.0, 0.0, 0.0, 0.0;   // bass .. low mids
```

## 5. Contract with the mesh beat tracker

Every hop, in order, on the loop task under the player mutex:

```rust
beat_mesh::feed_onset(t_mesh_us: i64, onset: f32, low_flux: f32, level: f32)
```

- **`t_mesh_us`**: the instant the hop describes (§3), on **mesh time**. The steps:
  1. The capture task stamps each DMA read with `esp_timer` µs when the read returns.
  2. `CaptureClock` fits sample index → local µs with a sliding-minimum offset over
     1 s windows. Late reads only raise the offset, so the minimum is the true DMA
     completion. A dropped buffer is forgotten within two windows, or at once on the
     driver's overflow callback.
  3. The decimator's group delay (23 capture samples, 0.72 ms) and the mic's own
     latency (`mic_delay_us`, 0 until measured, *unverified*) are subtracted.
  4. On the loop task, `audio_ffi::mesh_time_us` adds mesh time − local time. mesh_ffi
     reports that offset on every tick: `MeshTime::mesh_us(now) − now`, the clock that
     `apply_at` and the show epoch use (mesh.md §6.2–6.3). Effects' `time` is
     `(now − epoch)/1000`, with the epoch mapped from mesh time. So mesh time differs
     from show time by the per-generation constant `epoch_mesh_us`, and either works
     for cross-node alignment.
  5. Without a synced mesh, or with a report older than 2 s, the stamp is local µs
     plus the last known offset (0 if there never was a mesh). get_audio's `mesh_time`
     says which.
- **`onset`**: the raw spectral flux, dB/bin, half-wave rectified over all bins
  62 Hz–8 kHz. It is gain-invariant (§3). It is not the normalised `audio_onset`.
- **`low_flux`**: the same over the bins below 200 Hz.
- **`level`**: the AGC'd level 0..1, for weighting a node's vote (0 = at the noise floor).

**Where it plugs in:** `audio_ffi::beat_feed` in `firmware/player_app/audio_ffi.rs` calls
`beat_ffi::feed_onset` (docs/design/beat-mesh.md) once per hop. The hop is stamped with
`beat_ffi::mesh_time_us`, the beat's own view of the mesh clock, so a clock step is
re-expressed consistently on both sides (host builds also record the first 256 calls in
`BEAT_FEED_LOG` for tests). `get_audio`'s `mesh_time` flag still comes from
`audio_ffi::mesh_time_us`, which knows whether the mesh is synced.

**Latency the tracker can rely on:** a hop reaches the loop task ~25–40 ms after the
instant it describes:

- 10 ms: one hop.
- up to 5 ms: one DMA buffer.
- 0.7 ms: the decimator.
- the loop task's drain cadence.

get_audio's `ingest_age_us` reports the measured age. *(unverified)*

## 6. Telemetry (get_audio)

- **Protocol:** `ClientMessage.get_audio = 164` (`GetAudio{since_seq}`) and
  `ServerMessage.audio_state = 79`. It is a new arm rather than an extension of
  `get_sensors`: the reply carries up to 64 packed frames (768 B), polled at 5 Hz, and
  `SensorState` is the IMU's.
- **Firmware:** `audio_ffi::handle_get_audio` writes the reply zero-copy, like
  board_power_ffi. Boards without a mic answer `supported = false`.
- **The reply:**
  - The newest hop's uniforms and raw values: dBFS, floor and ceiling, band dBFS, flux,
    low flux.
  - The band edges.
  - Counters: clipped samples, DMA overflows, dropped hops, hops.
  - `hop_cycles`: measured on the device around `lm_audio_feed`, divided by the hops
    it made, so it includes the front end.
  - `mesh_time` and `ingest_age_us`.
  - The frames after `since_seq`: 12 B each (level, peak, bands[8], onset as 0..255,
    flags).
- **App** (board telemetry → Microphone): polls get_audio every 200 ms with the last
  seq, then draws:
  - A VU meter: level bar, peak hold (hold 1 s, fall 0.8/s), CLIP flag.
  - A 4 s scrolling spectrogram of the 8 AGC'd bands, with the onset strength under it.
  - The raw numbers, and the CPU share from `hop_cycles`.

  Both canvases draw at the displayed size × devicePixelRatio, like the existing
  plots. The model is in `audioTelemetryModel.ts`, tested in
  `web/tests/audioTelemetry.test.ts`.

## 7. Budget (ESP32-C6, 160 MHz, no FPU)

| | Estimate | Verified? |
|---|---|---|
| Heap block (pipeline ~3.9 KB + 16-hop ring ~2.2 KB + 64-frame history 0.8 KB) | 7016 B (`audio_pool_test` prints it; < 8 KB asserted; host layout, same alignment rules as riscv32) | host |
| Static RAM on every board (mic or not) | ~25 B (the block pointer, flags, the mesh offset) | `nm` on both images |
| DMA buffers | 4 × 640 B = 2.5 KB | — |
| Capture task stack | 4 KB (mini only; not in the stack_bound gate, which runs on the micless netstack image) | **no** |
| Flash | tables: Hann 1 KB, twiddles 1 KB, log table 256 B, halfband 48 B; the splancmini image's .bin is 2 345 600 B (the micless netstack image is 2 285 616 B; most of the difference is mini_board) | `nm`, `ls -l` |
| Front end | ~15 cycles × 32 k + ~110 × 16 k ≈ 2.2 M cycles/s (1.4 %) | **no** |
| Per hop | window 5 k + FFT ~40 k + split ~15 k + bins ~8 k + float ~10 k ≈ 80 k cycles (8 M cycles/s, 5 %) | **no** |
| Total | ~6–7 % of the CPU, at the capture task's priority in 0.5 ms bursts | **no**: read `hop_cycles` (all-inclusive; % = hop_cycles / 1.6 M) |

**Measured on splanc.mini (2026-12-27):** the mic task takes ~18 % of the CPU at 32 kHz
capture (`MIC TASKS`), about 3x the estimate above. It must run above loopTask (priority 9),
whose passes reach 50-90 ms: at priority 5 it waited those out, the 20 ms of DMA buffers
were overwritten without any queue-overflow event, and 40-75 % of the audio was lost
silently (`MIC RATE` read 4-9 kHz of 16). The beat tracker reads lost time as silence
between hops, so it never locked (0 % confidence on someone tapping). It now runs at 10.
`firmware/beat_mesh/tests/audio_e2e.rs` shows the tracker cannot survive that loss, and
covers audio to beat end to end with the board's recorded room noise and real knocks.

The badge (ESP32-C3, 160 MHz, also no FPU) has the same costs. RAM there is tighter. It
captures at 16 kHz (no decimator), and its `MicConfig` is written in `audio_i2s.cpp`
but commented out, because `LM_BOARD_LED_BADGE` is only on `kevin/c3-badge-native-mac`.

## 8. Verified vs not, and the bench checklist

**Host-verified** (`//firmware/audio:audio_unit_test`, `:audio_test`,
`//firmware/player_app:audio_pool_test`):

- The FFT against a naive DFT, with no overflow at full scale.
- The halfband's passband and stopband; DC removal; clip counting.
- The capture clock's minimum filter and its recovery from a lost buffer.
- Silence, tones landing in their bands, a sweep walking up the bands.
- Clicks at 120 BPM giving an onset every 50 hops, with stamps within ±8 ms.
- Gain invariance, kick vs hi-hat in `low_flux`, clipping, a level step.
- Through the C ABI: the pool writes into effects (including the mat4 binding),
  get_audio's frames and `since_seq`, the beat feed on mesh time, overflow and
  staleness handling.

**Needs hardware** (splanc.mini):

1. `MIC RAW` with the room quiet, then with a tap near the port. The low byte of each
   slot should be 0x00 (24-bit left-justified), and the values should move. If all
   slots are 0 or −1, check the WS slot (try `I2S_STD_SLOT_RIGHT`), the translator
   direction and the 1.8 V LDO.
2. `MIC` in a quiet room: level near the self-noise. Expect about −26 dBFS
   sensitivity − SNR → about −90 to −95 dBFS. Check `ovf 0`, `drop 0`, `running`.
3. A 1 kHz tone from a phone at a known SPL: band 4 (625–1175 Hz) should have the
   highest `band_dbfs`, and the level should match the datasheet sensitivity at
   94 dB SPL. This is the gain check.
4. Sweep 50 Hz–8 kHz: the spectrogram's bright row should walk up. Look for the
   T5848's low-frequency roll-off in bands 0–1.
5. Loud music (> 110 dB SPL near the mic): `clip` should stay 0 unless the acoustic
   overload point is reached. Check `peak_dbfs`.
6. `hop_cycles` in get_audio or `MIC`: record it in §7. CPU % = hop_cycles / 1.6 M.
   Check that render FPS is unchanged with the mic running.
7. Latency: tap the board while a scope or logic analyser watches an LED that an
   effect lights on `audio_onset` > 0.5. Also compare a hop's stamp with a click
   generated at a known esp_timer instant (GPIO-triggered buzzer). Set `mic_delay_us`
   from the measured offset.
8. Two minis on a synced mesh hearing the same click: their beat-feed stamps (a debug
   print in `beat_feed`) should agree within ±5 ms plus the acoustic path. Sound
   travels ~2.9 ms per metre.
9. A long run (≥ 1 h): `ovf` and `drop` stay 0, and heap and stack watermarks are
   stable.
