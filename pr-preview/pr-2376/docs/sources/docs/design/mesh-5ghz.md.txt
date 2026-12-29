# The 5 GHz mesh backhaul (ESP32-C5)

Companion to `mesh-discovery-invite.md`; it is that doc's §20. It lives in its own file while
that doc's stack (#1142 … #1205, §18/§19 on the camp and member-OTA branches) is in review,
and folds in when they land. Owner request, 2026-12-21: "I plugged 2 esp32c5s in. We want to
use those to start developing the 5GHz raw 802.11 mesh support."

Owner rules that bind this design:

- Wi-Fi and BLE backhaul look identical except for bandwidth (one transport abstraction).
  2.4 GHz and 5 GHz are two more legs of the same kind.
- The phone → gateway control link never drops. Mesh throughput or latency is traded away for
  it (`mesh-discovery-invite.md` §8).
- Effects keep running. No radio activity waits on the render, or the reverse.

## 20.1 The hardware

| | |
| --- | --- |
| Boards | 3 on hitl-rig-4: D0:CF:13:F9:30:D0 (A), D0:CF:13:F9:2F:80 (B), D0:CF:13:F9:31:7C (not used here) |
| Chip | ESP32-C5HF4 rev v1.0: one RISC-V rv32imac core at 240 MHz + LP core, 48 MHz crystal |
| Memory | 4 MB embedded flash (XMC), **no PSRAM**; 384 KB HP SRAM (the C6 has 512 KB) |
| Radio | **one** 1T1R Wi-Fi 6 radio, 2.4 GHz **or** 5 GHz (dual-band, not concurrent); BLE 5; 802.15.4 |
| Wi-Fi MAC | `SOC_WIFI_MAC_VERSION_NUM == 3` (the C6 is 2): a different register map and RX vector from the C6's |
| Factory image | IDF v5.5.1. Full backups taken before any write (`/home/claude/c5bk/`) |

**Build target (this PR).** `patches/embedded-esp32c5.patch` adds the following to `@embedded`:

- the `esp32c5` platform and board constraint;
- an rv32imac cc toolchain (same multilib as the C6);
- the `firmware_binary` board, and a bootloader `.bin` at **0x2000** (C5 ROM, like the P4);
- `@esp32c5_sdk`: the C5 prebuilt IDF v5.5.4 SDK from the same esp32-arduino-libs zip the
  C6 uses, extracted on its own so the C6/C3/P4 inputs don't change.

The SDK is IDF-only: no Arduino core for the C5 yet, so an app defines `app_main`. Rust
builds for `riscv32imac-unknown-none-elf`, the C6's triple: the existing toolchain matches
the C5 platform unchanged. `//firmware/c5mesh:c5raw_flashbundle` is the test app below; it
links the mesh backhaul's own frame codec (`ledmapper_netstack::p2p`) from Rust.

## 20.2 Phase-1 measurements (c5raw, two boards on one bench)

**Method.** `esp_wifi_80211_tx` sends Splanc Public Action frames, byte-identical to the
C6 mesh's (`p2p::encode`, test kind 0xF5). Promiscuous RX receives them. `US` regulatory
domain, low power (8 dBm unless noted), 20 MHz, no DFS channel touched, nothing sent on
2.4 GHz. Run 3 of 2026-12-21 (`.claude/c5mesh/runs/r3.log`); run 2 repeats the channel sweep.

**Channels** (6 Mb/s, 280-byte frames, i.e. a full 250-byte mesh MTU; 500-frame bursts, B's
delivery):

| Ch | Band | Burst PDR, 3 sweeps | Ping (100) ok | RSSI at B | Frames heard per 400 ms (A / B survey) |
| --- | --- | --- | --- | --- | --- |
| 36 | UNII-1 | 15 / 11 / 87 % | 84–92 | −76 | 6–25 / 26 |
| 40 | UNII-1 | 87 / 80 / 9 % | 88 | −78 | 49–71 / 114 (a −58 dBm BSS) |
| 44 | UNII-1 | 93 / 14 / 40 % | 90 | −81 | 0–12 / 126 |
| 48 | UNII-1 | 26 / 3 / 13 % | 79–87 | −84 | 0 / 21 |
| 149 | UNII-3 | 100 / 100 / 99.8 % | 100 | −84 | 0–1 / 1 |
| 157 | UNII-3 | 100 / 99.6 / 100 % | 100 | −84 | 0 / 0 |
| 165 | UNII-3 | 100 / 100 / 100 % | 100 | −83 | 0 / 0 |

- UNII-1 here is shared with a neighbouring wide (80 MHz) BSS. Losses come in **runs of
  hundreds of frames**: B hears a contiguous stretch, then nothing. That is a long
  transmission on the shared channel, not marginal SNR (the RSSI is the same as on UNII-3).
- UNII-3 is clean here: 100 % at the same RSSI.
- A one-shot channel pick would have been wrong for UNII-1 on two sweeps out of three, 20 s
  apart. Hence the re-evaluation in §20.3.

**PHY rates on ch 149** (280-byte frames; bc = broadcast, uc = unicast with the MAC's ACK):

| Rate | PDR bc / uc | Air time per frame, measured (model) | Goodput bc | Ping RTT median | One-way |
| --- | --- | --- | --- | --- | --- |
| 11a 6 Mb/s | 100 / 100 % | 447 µs (404) | 4.4 Mb/s | 1054 µs | 512 µs |
| 11a 12 Mb/s | 100 / 100 % | 257 µs (212) | 7.7 Mb/s | 665 µs | 317 µs |
| 11a 24 Mb/s | 100 / 100 % | 163 µs (116) | 12.1 Mb/s | 472 µs | 221 µs |
| 11a 54 Mb/s | 19 / 33 % | 113 µs (64) | — | 358 µs (44/50) | — |
| HT MCS0 | 100 / 100 % | 435 µs (376) | 4.5 Mb/s | 1035 µs | 500 µs |
| HT MCS7 | fails at −84 dBm | | | 2/50 | |
| HE SU MCS0 | 100 / 100 % | 379 µs (292) | 5.2 Mb/s | 936 µs | 450 µs |

- The vendor TX path costs **~45 µs per frame** over the PHY air time (the "model" column
  is the C6 backhaul's own `p2p::airtime_us`). Pace on measured + 50 µs.
- A unicast adds the ACK: 6 Mb/s 507 µs against 447 µs broadcast (SIFS + ACK ≈ 44 µs).
  On clean UNII-3 nothing was retried (0 duplicates). On UNII-1 the MAC retried (up to 115
  duplicates in 500), and the TX-done callback reported success either way. Software
  dedup by sequence number is required, as on the C6.
- At this bench's −84 dBm (boards apart on the rack, ~92 dB path loss), 24 Mb/s is the
  fastest rate with full delivery. That is 2.6× the 6 Mb/s goodput with the same reach margin
  here.

**Frame size** (ch 149, 100 % delivery at every size):

| Size | 6 Mb/s per frame | 24 Mb/s per frame | 24 Mb/s goodput |
| --- | --- | --- | --- |
| 64 B | 161 µs | 93 µs | 2.9 Mb/s |
| 128 B | 243 µs | 114 µs | 6.7 Mb/s |
| 280 B (mesh MTU) | 443 µs | 163 µs | 12.0 Mb/s |
| 600 B | 858 µs | 267 µs | 16.7 Mb/s |
| 1400 B | 1896 µs | 527 µs | 20.2 Mb/s |

**TX power** (ch 149, 6 Mb/s): 2 / 5 / 8 dBm gave −91 / −88 / −84 dBm at B, 100 % delivery
each. The power setting tracks 1:1, and the floor is far below anything a room needs.

**Latency and timing** (clean channel):

- The responder's turnaround is 29–34 µs: RX callback to `esp_wifi_80211_tx`, through a
  FreeRTOS queue.
- The two-way clock-offset estimate (t1..t4 with `esp_timer` on each side) has a **standard
  deviation of 1–3 µs** over 30–100 exchanges at 6/12/24 Mb/s. RTT p95 − median ≤ 10 µs.
- The RX callback runs 7–28 µs after the hardware RX stamp (`rx_ctrl.timestamp`, spread
  over a test). Use the stamp, not the callback time.

**One radio, two bands (time-sharing).** B alternates ch 149 and ch 6, listening only on
2.4 GHz. A sends one frame per ms on 149 for 2 s.

| Dwell 5 GHz / 2.4 GHz | Delivery | 5 GHz duty measured |
| --- | --- | --- |
| 50 / 50 ms | 49.3 % | 55 % |
| 20 / 20 ms | 47.5 % | 53 % |
| 90 / 10 ms | 88.0 % | 99 %¹ |

¹ The dwell loop's on-5 GHz share over-counts at short 2.4 GHz dwells.

- `esp_wifi_set_channel`: **0.9 ms within 5 GHz** and **1.3 ms across bands** (worst case).
- A frame sent while the radio is on the other band is lost. There is no dual-band receive.
- **A C5 bridges 2.4 ↔ 5 GHz only by time-sharing**: delivery on each band equals its duty
  share, minus ~1.3 ms per switch.

**Findings for the firmware port:**

- RX length: `dump_len` over-reports, so the frame is `sig_len − 4`. This is the same
  trap the C6 netstack's RX length had (mesh M3).
- Promiscuous RX hands up frames that **failed reception** (`rx_state != 0`, bad FCS). Run
  3 parsed some as valid test frames on noisy channels and at MCS7. They must be dropped.
  c5raw now does, but this fix has not yet been re-run on the bench.
- `esp_wifi_config_80211_tx` refuses an 11a/HT/HE rate while the radio sits on a 2.4 GHz
  channel: tune first, then set the rate. It works with the driver running.

## 20.3 Channel selection: non-DFS only, and how it joins §17

**Candidates.** 2.4 GHz {1, 6, 11} (§17.2) plus the region's **non-DFS 5 GHz channels**:
UNII-1 {36, 40, 44, 48} and, where allowed, UNII-3 {149, 153, 157, 161, 165}. The
regulatory table lives in firmware, keyed by the region the app provisions (§20.7). **DFS
channels (52–144) are never candidates**: a mesh can't do radar detection, the 60 s channel
availability check, or forced moves within 10 s, and it gets no benefit from them.

**Survey (formation, §17.2).** The same dwell-and-score procedure:

- Same score: `busy_permille + 150 × meshes + 50 × APs`.
- On a C5 the candidate set grows to 3 + 9 channels. With a 0.9–1.3 ms switch, a round
  costs dwell time, not switching. 3 rounds × 12 × 120 ms ≈ 4.3 s at formation.
- **Wide BSSs:** a 5 GHz AP on 80 MHz occupies four 20 MHz channels. The survey counts a
  frame on every channel it covers: the AP beacon's VHT/HE operation element gives the
  centre and width.
- **Tie-break:** UNII-3 before UNII-1 where legal (it is usually quieter: outdoor point-to-
  point links aside, fewer client devices use it), then 1, 11, 6 on 2.4 GHz.

**Re-evaluation and migration (§17.3) apply unchanged.**

- The bench shows why they matter on 5 GHz: UNII-1's delivery swung from 87 % to 9 % on the
  same channel 20 s apart.
- `ChannelMove{to, at}` can cross bands only when **every** member can follow (all C5s). A
  mixed mesh's home channel stays on 2.4 GHz (§20.4).

**AP-anchored meshes** follow the AP's channel, as today. An AP on a non-DFS 5 GHz channel
gives a C5-only mesh a 5 GHz home. An AP on a DFS channel doesn't: the mesh can't transmit
its own frames there without the AP's radar duties. Then the C5s run the mesh on a non-DFS
channel and reach the AP channel by time-sharing (§20.4), or the gateway stays on the AP and
the members camp (§18).

## 20.4 Mixed meshes: C6 (2.4 GHz only) + C5 (dual-band)

**The constraint.**

- A C6 is 2.4 GHz only.
- A C5 is on one band at a time and switches in ~1.3 ms.
- A C5 is never on both bands at once.

**Options:**

| Option | How | Cost |
| --- | --- | --- |
| **A. One band per mesh, 2.4 GHz when any C6 is in it** | A C5 in a mixed mesh behaves exactly like a C6. 5 GHz is used only by all-C5 meshes. | Simplest; a mixed mesh gets none of 5 GHz's capacity. |
| **B. A 5 GHz core with C5 bridges to 2.4 GHz islands** | C5 bridge nodes time-share: two air legs, `air24` and `air5`, each with `capacity × duty`. Islands of C6s hang off bridges. | Each bridge loses its duty share on each band, plus a switch per period. The flood must route across bridges. A bridge is never the gateway: the gateway never hops, by the §8 rule. |
| **C. BLE bridges between bands** | A C5 on 5 GHz full-time links to a C6 over a BLE leg (§7). BLE and Wi-Fi coexist on the C5 as they do on the C6. | ~4 KB/s per BLE link (§7). Fine for control and time, slow for effect shares. |

**Recommendation: A now, B later (milestone 5G-4). C comes free** once the C5 has the BLE leg.

- Every mesh semantic already works per leg. Option B is a scheduling problem inside the
  backhaul: a duty-cycled `Radio` for the bridge's air legs. Nothing above the backhaul
  changes.
- **B's schedule:**
  - The bridge spends its 2.4 GHz dwell in the island's time-beacon slots (mesh time is
    synced to ~1 ms, M4). Frames for the other band wait in that leg's queue.
  - **Control floods** take the higher-priority leg first and are retried after the switch.
    They are never dropped (§8). Effect pages take the larger duty share (5 GHz, 70–90 %).
  - **Hysteresis:** each band keeps a minimum dwell of 10 ms, so it is never starved by
    switching (1.3 ms/switch → ≤ 13 % overhead at 10 ms dwells).

## 20.5 Backhaul-agnostic semantics

- **The same frame on every leg.** c5raw already sends the mesh's Public Action frame from
  the same Rust codec. A C5 adds legs `air5` (and `air24` when bridging) to `Legs`.
  `RxMeta.backhaul` names the leg, the dedup ring relays once per leg, and the envelope,
  replay windows, membership, sessions, time and effect sharing don't change (§4).
- **MTU stays 250 B** (the mesh's MTU is per stack, not per leg). 5 GHz only raises
  `capacity`.
- **`leg_caps()` for `air5`:**
  - MTU 250 B;
  - capacity 12 Mb/s at 24 Mb/s, 4.4 Mb/s at 6 Mb/s (measured goodput);
  - one-hop latency 0.2–0.5 ms;
  - cost 1, so the planner prefers it to BLE (cost 4) and treats it like 2.4 GHz air.
- **Rates:**
  - Unicasts start at 24 Mb/s and fall back to 6 Mb/s after `SLOW_AFTER` give-ups
    (`wifi_p2p` policy).
  - Broadcasts go at 6 Mb/s. 5 GHz has no 1 Mb/s, and 6 Mb/s OFDM is its most robust rate.
- **The radio seam.** `WifiP2p` is pure logic over a `Radio` trait. The C5 implements
  `Radio` on the vendor path:
  - `esp_wifi_80211_tx`, plus the TX-done callback for completion;
  - promiscuous RX with the `rx_state` filter and the `sig_len − 4` length;
  - `rx_ctrl.timestamp` for RX stamps.

  The C6 keeps its netstack MAC. Porting the register-level netstack MAC to the C5's MAC v3
  is a separate, later choice (§20.8, desk).

## 20.6 Time sync

- M4's two-step time beacons port as they are. The C5 supplies:
  - an RX stamp (`rx_ctrl.timestamp`);
  - a TX completion time (the TX-done callback; or `SOC_WIFI_HW_TSF`, also present on the
    C5).
- Measured on the vendor path: the two-way offset scatter is 1–3 µs SD, and the callback
  runs 7–28 µs after the RX stamp.
- M4 reached 47 µs on the C6 netstack with hardware stamps, and the render grid (~1 ms
  FreeRTOS tick) dominates the error either way. **The C5 meets the ~1 ms mesh-time target
  with margin.** A 5 GHz leg needs no change to `MeshTime`.
- **Across bands:** a bridge has one clock, so it relays time between bands like any
  multi-leg node.
  - Its beacons on each band carry that band's two-step stamps.
  - The time beacon's slot sits on the bridge's dwell boundary, so the period is unchanged.
- **FTM** (`SOC_WIFI_FTM_SUPPORT`) is available on the C5 too (`mesh-ftm.md`), and
  5 GHz's wider OFDM symbols give finer ranging.

## 20.7 Regulatory notes

This section is a design input, not legal advice. Confirm per market before shipping.

- **DFS (52–144): never used.** Radar detection, channel availability checks and forced
  moves are mandatory there; the mesh can't do them.
- **UNII-1 (36–48):**
  - US: indoor and outdoor, up to 1 W.
  - EU / UK: 200 mW EIRP, **indoor only**.
  - Japan (W52): indoor only.
  - It is the safest 5 GHz default. Outdoor installs (events, gardens) in the EU or Japan
    must not use it.
- **UNII-3 (149–165):**
  - US: up to 1 W.
  - EU: only as SRD at 25 mW EIRP (5725–5875 MHz).
  - Not available in Japan.
  - China: allowed.
  - Use it only where the region table says so.
- **Power.**
  - Fixtures in one room need little power: 2 dBm reached 100 % at −91 dBm across the
    rack here.
  - The mesh runs a low default (8 dBm) and adapts per link, which stays far inside every
    region's limit, including EU SRD.
- **Region source.**
  - `esp_wifi_set_country_code` is set from the region the app provisions (phone locale,
    confirmed by the user). With no region the firmware falls back to **2.4 GHz only**,
    the world-safe default.
  - 802.11d learning from APs (`ieee80211d_enabled`) may narrow the region but never
    widens it.
  - c5raw hard-codes `US` for the bench.

## 20.8 Milestones

| | Milestone | Content | Gate |
| --- | --- | --- | --- |
| 5G-1 | **Bring-up (this PR)** | esp32c5 build target; c5raw raw-link test; these measurements | builds in CI; bench run 3 |
| 5G-2 | **C5 mesh member, vendor radio** | `Radio` on the vendor path (§20.5) for `WifiP2p`; a C5 **camped member** image (§18: no IP, no AP) that renders effects and runs the mesh over the existing gateway's control path; an Arduino-free player shell or the arduino-esp32 C5 core | meshsim + HITL: 2 camped C5 members in a C6-gateway mesh on 2.4 GHz (option A); relayed controls 100 %, effects never park |
| 5G-3 | **5 GHz channels** | region table; §17.2's survey and score over the 5 GHz candidates (wide-BSS aware); `ChannelMove` within 5 GHz for all-C5 meshes | meshsim per-channel loss incl. UNII-1 burst loss; HITL all-C5 mesh picks and leaves a busy channel |
| 5G-4 | **Dual-band bridges** | `air24` + `air5` legs with duty-scaled capacity; bridge scheduling on mesh time; flood across bands | meshsim; HITL 2 C6 + 2 C5 on rig-4: control 100 % across the bridge, ≥ 5 min soak with no drops |
| 5G-5 | **C5 gateway** | the phone's control link on a C5: the BLE leg first, then wss (needs the IP-stack decision: port the netstack MAC to MAC v3, or the vendor stack + lwIP) | the control-link soak (`control-link-over-mesh`) on a C5 gateway |

**Prerequisite.** PR #1240 retypes rig-4's C5s as `esp32c5`, out of the C6 pool, before any C5
HITL lane.
