# Beat tracking across the mesh: many microphones, one beat, no leader

Status: implemented and host-tested (`//firmware/beat_mesh`, its room simulation, the
player's `beat_ffi.rs` and the mesh's `BEAT` port). Not yet run on hardware: §11 lists what
needs a bench.

## Owner's request

> The microphones across a mesh should coordinate to achieve better beat detection than a
> single one can alone.

> How do we make that pooled beat detection robust to fixtures coming and going? Electing
> one to do the computation centrally seems wrong somehow.

So, two requirements:

- **Pooled.** Fixtures with microphones combine what they hear, and the room gets a better
  beat than its best microphone would give alone.
- **Leaderless.** No fixture is special. Every fixture runs the same code, fixtures join
  and leave at will, and a fixture alone works by itself.

## Contents

1. Summary
2. The contract with the audio front end
3. One node's tracker
4. Pooling the evidence
5. Agreeing on the beat
6. Fixtures coming and going, and mesh time
7. Wire format and airtime
8. Evaluation: the room simulation
9. CPU, RAM and flash
10. Firmware integration
11. What needs hardware
12. Open questions for the owner

## 1. Summary

Every fixture runs the same two loops. **Evidence is shared symmetrically**, and **the beat
is agreed by gossip**.

- **Evidence.** Each fixture with a microphone turns its audio into a one-byte-per-10 ms
  onset strength. It broadcasts that stream to its radio neighbours, four times a second.
- **The pool.** Each fixture fuses its own stream with up to six of its neighbours'.
  - Each neighbour's stream is aligned by cross-correlation and weighted by its measured
    signal-to-noise ratio.
  - A stream that stops arriving ages out of the pool.
  - One tempo and phase tracker runs on the fused envelope.
  - A fixture alone pools one stream: its own. That is the whole fallback mode.
- **The oscillator.** Each fixture renders the beat from its own oscillator: a continuous
  beat clock in mesh time. Four times a second it broadcasts that oscillator together with
  its tracker's estimate. It steers its oscillator toward a consensus of:
  - its own evidence and its neighbours' evidence: the circular mean of phase, and the
    mean of tempo;
  - a coupling term toward its neighbours' oscillators (Kuramoto style), which is what
    makes every fixture flash on the same millisecond.
- **Octaves and other music.**
  - Tempos are folded by octave, so a neighbour locked at double tempo votes for the
    grid instead of fighting it.
  - The octave itself is decided by a vote.
  - Tempos that are incompatible after folding are ignored. Fixtures hearing different
    music therefore form separate groups.
- **The counter.** The beat counter agrees by max-consensus. A fixture that joins adopts
  its neighbours' clock outright.
- **Mesh clock steps.** When the mesh clock steps, the beat is re-anchored rather than
  glitched.

Results from the host simulation (§8, three seeds, six fixtures):

- **Pooling beats the best single microphone.** F-measure at ±70 ms, pooled against the
  best single mic: 1.00 vs 0.67 in a loud party room, and 0.99 vs 0.72 with 25 % packet
  loss. It matches the best mic where one mic is already perfect.
- **The fixtures agree.** Rendered beats agree within **1–3 ms p99** in steady state.
- **Fast convergence after changes:**
  - a joining fixture agrees within 0.5 s;
  - a re-merged partition within 0.5–1.7 s;
  - a fixture whose mesh clock stepped 80 ms within 1.3–2.5 s.

**Cost:**

- **Airtime:** one 77-byte body per fixture every 250 ms, never relayed. That is ~0.6 % of
  the channel per fixture at 1 Mb/s, and ~0.1 % at 6 Mb/s.
- **C6:** one heap block, only while it is used (§9): 10.7 KB with a microphone, 7.6 KB
  without; ~20 B of `.bss`; ~30 KB of flash. The CPU cost is an estimated ~6 % of the 160 MHz core, which needs a
  hardware measurement.

### Why not elect a fuser

The first draft elected one fixture to fuse every stream and conduct the beat. The owner's
instinct was right:

- **The election is the fragile part.**
  - Every join, leave, partition and merge becomes a failover.
  - Every failover needs a handover of state (the tracker's history) or a re-acquisition
    of the beat.
  - The rendered clock has to survive a change of source.
  - The sim's sparse-music scenario showed that a missed segment at a failover diverged
    by a whole beat.
- **It is a single point of failure for the mesh's best feature.** The leader's position
  also decides what the room hears best.
- **The leaderless design needs no special cases.** Every fixture computes the same thing
  from roughly the same inputs. Joins, leaves and merges only change how many inputs there
  are. Agreement comes from coupling, which degrades gracefully: two halves of a partition
  each keep a beat, and they pull together again when they meet.

The cost is that the tracker runs on every fixture rather than on one. On the C6 that is an
estimated few percent of a core (§9).

## 2. The contract with the audio front end

The audio front end is a separate piece of work. The interface between it and this layer:

| Direction | What | Where |
| --- | --- | --- |
| In, every 10 ms hop | `beat_mesh::feed_onset(t_mesh_us, onset, low_flux, level)` | `firmware/player_app/beat_ffi.rs` (C: `lm_beat_feed_onset`) |
| | `t_mesh_us`: the hop's capture time on mesh time, latency-compensated | stamp with `beat_mesh::mesh_time_us(esp_timer_us)` (C: `lm_beat_mesh_time_us`) |
| | `onset`: half-wave-rectified spectral flux, all bands | |
| | `low_flux`: the same below ~200 Hz | |
| | `level`: loudness 0..1 | |
| Out, uniforms | `audio_bpm` (1) | `uniform_pool.rs` `BEAT_ENTRIES` |
| | `audio_beat_phase` (1, 0..1, 0 = on the beat) | |
| | `audio_beat` (1, a counter that increments on each beat; compare with a state copy, like `imu_tap`) | |
| | `audio_beat_conf` (1, 0..1; always written, 0 when there is no beat) | |

`audio_level`, `audio_peak`, `audio_bands` and `audio_onset` belong to the audio front end.

`feed_onset` never blocks. It queues the hop and runs the node if no other task is running
it (§10).

## 3. One node's tracker

**Onset strength signal** (`oss.rs`):

- `c = onset + low_flux`, so the kick band counts twice. The kick carries the beat in most
  dance and pop music. It is also the band least occluded by bodies and least present in
  speech.
- `y = sqrt(c)` compresses peaks.
- The signal is normalised by a running mean (τ = 1.5 s) and a running mean absolute
  deviation (τ = 3 s): `z = (y − mean) / dev`, half-wave rectified, then quantised to
  32 counts per deviation (0..254; 255 marks a missing hop).
- This makes streams from microphones of different gain, distance and noise floor directly
  comparable. It is also the wire format: one byte per hop.

**Tracker** (`tracker.rs`). This is the same code for one microphone and for a pooled
envelope. It analyses every 250 ms:

1. **Autocorrelation** of the last 7.68 s (768 hops), mean removed, lags 16–300 hops, in
   integers. The C6 and C3 have no FPU.
2. **Tempo.** A harmonic comb, `S(τ) = A(τ) + A(2τ±1)/2 + A(3τ±2)/3`, over τ = 33–100 hops
   (60–182 BPM).
   - It is weighted by a log-normal prior centred on 120 BPM, one octave wide.
   - The peak is refined parabolically.
   - **Octave hysteresis:** a candidate an octave away must win by 1.3× for six analyses
     in a row; any other candidate by 1.1× for three.
3. **Phase.** A comb over the last six beats, with weights decaying into the past and
   [1, 2, 1] smoothing. While locked, it is biased toward the predicted beat, so syncopation
   does not flip it.
4. **PLL.** Phase gain 0.3, plus a type-2 period nudge so a tempo ramp is followed without
   a standing lag. Four misses in a row re-acquire.
5. **Confidence** = tempo clarity × phase clarity × (1 − phase error / 0.15), smoothed.

## 4. Pooling the evidence

**Every node with a microphone broadcasts its stream.** It sends `Onsets`: the hops since
its last body, mesh-time stamped, with a self-reported quality (§7).

**Every node pools** (`pool.rs`) its own stream with up to `S − 1` neighbours' streams.
The firmware uses S = 7 on the C6.

1. **Align on mesh time.** Hop *i* of a batch lands on the 10 ms mesh grid at
   `round((t0 + i·10 ms) / 10 ms)`. Its sub-hop remainder becomes the stream's starting
   shift.
2. **Remove each stream's lag.**
   - Every second, each stream is cross-correlated (Pearson, ±60 ms) against the pool with
     that stream left out, over the last 3 s.
   - The parabolically refined peak is the stream's lag, smoothed over time.
   - The weighted mean lag is pinned at 0, so the fused timeline is the room's mean arrival
     time.
   - This absorbs speed-of-sound differences (2.9 ms/m), each node's latency-compensation
     residual, and mesh-time residuals.
3. **Weight by measured SNR.**
   - If a stream is music plus independent noise, its correlation with the music is
     ρ = √(SNR / (1 + SNR)), so SNR = ρ² / (1 − ρ²). The weight is that SNR
     (maximal-ratio combining), clamped to 0.02..10.
   - So an occluded microphone, one next to a loud talker, or one hearing the next room
     fades out of the mix on its own.
   - A newcomer starts at a prior from its self-reported quality, and is measured within a
     second.
4. **Age out.** A stream silent for 2 s leaves the pool.
5. **Cap: keep the k best.**
   - At most S streams are pooled. The node's own stream always has a place.
   - A newcomer replaces the weakest neighbour that has had 5 s to prove itself, if the
     newcomer promises clearly more (1.5×).
   - In a large mesh, each node therefore pools its own microphone and the six most useful
     neighbours it hears.
6. **Fuse** each grid hop 400 ms after it happened, by which time late batches have
   arrived: the weighted mean of the lag-shifted streams present, fed into one tracker.

Fusing envelopes is better than voting on decisions. A tracker on the pooled envelope sees
every microphone's evidence for the same beat at once. Voting between trackers only sees
each tracker's conclusion, and a wrong tracker is usually confidently wrong.

**A node with no microphone** pools its neighbours' streams. It renders their beat, and
its own evidence comes from them.

## 5. Agreeing on the beat

**What each node renders.** Each node renders its own **oscillator**: a `conductor.rs`
beat clock.

- Every 250 ms it emits a segment `{at, phase, period, conf}` that starts at `now + 150 ms`.
- Each segment continues the previous one exactly.
- A PI loop steers the tempo toward a target:
  - the proportional part absorbs a phase error over ~2 beats, at most ±12 % of tempo;
  - an integral part learns a tempo bias.
- The renderer (`render.rs`) evaluates the segments deterministically in integers at any
  mesh time.
  - A segment that does not continue the rendered clock is blended in over ≥ 200 ms, never
    faster than half the tempo. The phase therefore never runs backwards and never skips.

**What each node gossips.** Every 250 ms each node broadcasts a `Model`:

- its oscillator's current segment;
- its own evidence (the pooled tracker's beat, period and confidence).

**The consensus** (`node.rs` `consensus`). Each segment, a node combines these inputs, each
aged linearly to nothing over 2 s:

- its own evidence (weight = confidence);
- each neighbour's evidence;
- each neighbour's oscillator.

It combines them in these steps:

1. **Reference tempo.** This is the last consensus tempo, or the heaviest input at
   start-up.
2. **Octave folding.** Each input's period is folded against the reference by ×½, ×1 or
   ×2.
   - An input more than 5 % off after folding is **incompatible** and ignored. It belongs
     to other music.
   - If most of the weight has been incompatible for four segments, the reference moves:
     the music changed.
3. **Octave vote.** The weights are summed per fold class. The other octave wins only at
   1.5× the weight of the current one, for a second in a row. An octave flip is the most
   visible error a beat light can make.
4. **Tempo.** The weighted mean of the evidence's folded periods.
   - Oscillators are not averaged into the tempo, because they carry their loops'
     corrections. Coupling tempo through them would chain every node's integrator.
   - With no evidence anywhere, the oscillators' mean is used instead.
5. **Phase: tracking.** The circular mean of the evidence's phases at the segment start,
   in turns (`sin_turns`, `cos_turns`, `atan2_turns`).
   - A double-tempo input also beats on our off-beats, so its nearer beat is taken.
6. **Phase: coupling.** To the tracking error, add `K = 2` × the coherence of the
   neighbours' oscillators × their mean phase **difference** from ours.
   - This is a Kuramoto term. It is zero once the group agrees, so it pulls the clocks
     together without diluting tracking. Were the oscillators averaged in with the
     evidence, every clock lagging a tempo ramp would hold every other one back. That is
     what the first version did, and it cost F on the DJ ramp.
   - Two nodes whose evidence differs by *e* settle *e* / (1 + 2K) apart.
   - At exactly half a beat the coupling takes its sign from the evidence. Otherwise the
     two could cancel and pin a node on the off-beat; the sim found that.
7. **Confidence.** The strongest evidence's confidence × the evidence's coherence. With
   oscillators only, their confidence decays by 0.92 per segment, so freewheeling nodes
   cannot keep each other confident forever.

**The counter** agrees by **max-consensus**. If a coupled neighbour's oscillator is whole
beats ahead of ours and its phase is within 0.2 beat of ours, our counter jumps forward to
match. It never goes back. Effects comparing `audio_beat` with a state copy see one beat
counted late, never a beat counted twice.

**Joining.** A node with no oscillator of its own adopts its heaviest compatible
neighbour's oscillator outright. It flashes with the group from its first segment.

**Other music** (`solo`). A fixture next to a different sound system leaves its group when
all of these hold for 5 s:

- its own microphone, tracked alone, is confident (≥ 0.7);
- its stream barely correlates with the pool (ρ < 0.15);
- its tempo is incompatible with the pool's.

While solo, its own microphone's tracker is its evidence. Neighbours that are compatible
with that tempo are its group. It rejoins once its microphone hears the group's tempo again
for 5 s. Merely losing confidence, for example in a break in the other room's music, is not
enough.

## 6. Fixtures coming and going, and mesh time

| Event | What happens | Measured (§8) |
| --- | --- | --- |
| A fixture joins | Adopts its best neighbour's oscillator at its first segment. Its stream enters the neighbours' pools at its prior weight, and is measured within 1 s. | Agrees within 0.5 s |
| A fixture leaves (or dies) | Its stream ages out of the pools (2 s) and its model out of the consensus (2 s, linearly). Nobody's clock depended on it. | F unchanged |
| Partition | Each side keeps its own consensus. Each side's pool loses the other side's streams. | Each half agrees within 2–12 ms p99 (2–3 mics in the loud room) |
| Merge | The coupling pulls the two halves' oscillators together; the counter takes the larger. | Agrees within 0.5–1.7 s |
| A fixture hears other music | Incompatible tempo, so it is excluded from the room's consensus and from the room's pools (low ρ). After 5 s it runs on its own microphone. | Room unaffected; odd node F 0.96 vs 0.96 alone |
| Alone | The same code with one input. | Same as a single mic |
| Packet loss | A missed `Model` is covered by the next (250 ms), and a missed `Onsets` is a gap the pool fills from other streams. | 25 % loss: F 0.99 |
| Mesh clock steps | Re-anchored (below). | Agrees again within 1.3–2.5 s, no jump |

### Mesh time: findings

From `firmware/mesh/src/meshtime.rs`, `timesync.rs`, mesh.md §6 and synced-show.md:

- **No root.**
  - Each node aggregates its synced neighbours with Marzullo, falling back to the median
    at low confidence.
  - A correction is applied as a step only if it exceeds 50 ms, at high confidence, with
    ≥ 3 agreeing peers. Otherwise it slews at ≤ 500 ppm (0.5 ms/s).
  - A node alone holds its own clock.
- **Steps happen at specific moments:**
  - **Joining.** An *Unsynced* node adopts its synced neighbourhood with a step of any
    size, typically seconds or more. It is *Unsynced* after boot and after MESH ON.
  - **Founding.** It steps to the latest clock among the nodes heard.
  - **Forming.** For the first 10 s after either of those, it steps again to a synced
    neighbourhood more than 50 ms away, or to the latest forming clock.
  - **Synced.** It steps only for corrections over 50 ms with a quorum.
- **Partition and merge.**
  - Each side stays *Synced* on its own Marzullo. The sides drift apart at their crystals'
    relative rate, tens of ppm: below 1 ms over a minute-long partition, but ~100 ms after
    hours.
  - Nothing merges explicitly. After a long partition, the two halves' samples disagree.
    With two comparable halves, Marzullo's intersection may lack a quorum, so time
    **slews** at 0.5 ms/s: 100 ms takes ~200 s to close.
  - During that time every mesh-time effect, the beat included, shows the disagreement.
    The beat agrees in mesh time, so its real-time spread equals the clocks' spread. It
    cannot and should not do better: it would then disagree with `apply_at` effects.
- **A rebooted neighbour** resets its fit after 3 outliers; it is not a step for us.
- **Slews** move mesh time by ≤ 0.25 ms per update (2 Hz beacons). For the beat this is
  just mesh time; it is invisible.

### What the beat layer does

`beat_ffi.rs` tracks the mesh-minus-local offset each mesh tick. Before membership or
before mesh time, the offset is 0: local time, which is a node alone on its own clock. An
offset change of more than 2 ms between passes is a **step**. A slew moves at most a few
µs per pass. The node's `clock_step(delta)` then re-expresses everything held in the old
time:

- the oscillator and the renderer's segments, so the rendered beat continues unbroken in
  local time;
- the pool's fused timeline and its tracker, and its own stream's ring (stamped by its own
  clock; the neighbours' streams were stamped by theirs and stay put);
- arrival times.

Nothing restarts or relearns. The coupling then eases the beat back onto the group's in the
corrected mesh time, through the renderer's blend.

The render task reads the renderer and the offset it runs on from one seqlocked snapshot,
so a frame never pairs a re-anchored clock with the pre-step offset.

## 7. Wire format and airtime

Port **28 `BEAT`** (`splanc_mesh::ports::Port::Beat`; mesh.md §5.3):

- not admin-class: a member's envelope is enough;
- not high-priority;
- broadcast **one hop with hop limit 0** (`MeshStack::send_local`, new), never relayed.

The beat is a neighbourhood's business. One-hop gossip still propagates agreement across
hops through the coupling, so airtime per node does not grow with relays or mesh size.

The format is fixed-layout big-endian with the type first, like every Splanc port body.
The rules `swarm_wire.proto` states for its schema apply here too:

- worst-case sizes are asserted;
- fields never change meaning;
- readers ignore trailing bytes.

A body is one or more records, each `len u8 ‖ message`. A node sends **one body per
250 ms**, holding its onsets since the last body and its model.

| Message | Contents | Bytes |
| --- | --- | --- |
| `Onsets` (0x01) | seq, quality, level, `t0_us` (i64), n, n × u8 hops | 13 + n (25 hops: 38; worst 45) |
| `Model` (0x02) | flags, seq u16, oscillator {at i64, beat u32, frac u16, period u32, conf}, evidence {beat i64, period u32, conf}, streams | 37 |
| Body | `[38][Onsets][37][Model]` | **77** (asserted ≤ 80, UWB's payload; 802.11's is 200) |

**Airtime.** The on-air frame is the 77 B body + 24 B `MeshPacket` header + 22 B envelope
+ ~38 B of 802.11 management header, Public Action and LinkFrame tags and FCS, so ≈ 160 B.
That matches §10.3's ~150 B fader frame.

| | 1 Mb/s DSSS | 6 Mb/s OFDM |
| --- | --- | --- |
| One body | ~1.5 ms | ~0.24 ms |
| Per fixture (4 Hz, no relays) | 0.6 % of the channel | 0.1 % |
| 6 fixtures | 3.6 % | 0.6 % |
| 16 fixtures | 9.6 % | 1.5 % |
| 32 fixtures | 19 % | 3.1 % |

For comparison, against the mesh budgets:

- **Beacons.** mesh.md §10.3 puts 6 fixtures' beacons at ~0.6 % and a 30 Hz fader drag at
  ~9 % at 1 Mb/s. Six fixtures' beat costs 40 % of a fader drag, continuously while music
  plays.
- **Live control.** §6.4 measured live control at 60 Hz with ≥ 97 % delivery for 6 fixtures
  and 45 Hz for 16 on adaptive rates. Adaptive rates average 2.5–4.9 Mb/s (§4.6), where the
  beat costs ~0.15–0.3 % per fixture.
- **Receive cost.** It is 4 frames/s per neighbour, each one envelope check.

32 fixtures at 1 Mb/s is the only uncomfortable case; see §12. Messages without a mic stay
small: a mic-less fixture sends only its `Model`, 39 B.

## 8. Evaluation: the room simulation

`//firmware/beat_mesh:beat_sim_test` (`tests/simlib.rs`, `tests/sim.rs`). One synthetic
song plays through a room to N microphones, and N nodes run the firmware's `Node<7>` over a
simulated mesh.

**Music:**

- kick, snare, hi-hats (optionally swung) and syncopated notes, with a few ms of human
  timing jitter;
- breakdowns with no kick;
- a DJ's tempo ramp.

**Room:**

- one PA, with propagation at 343 m/s and distance attenuation;
- occlusion, which removes the highs;
- independent noise at each microphone: a flux floor, Poisson crowd onsets, and talkers
  whose speech-like bursts are loud at the nearest microphone.

**Timing:**

- each node's hops have their own phase;
- a constant stamping residual (±2 ms; ±5 ms in F);
- a mesh clock error when rendering (±50 µs, matching mesh-m4's 47 µs; ±150 µs in F).

**Mesh:**

- every body is delivered one hop to everyone, with a 3–30 ms delay and independent loss;
- partitions, joins, deaths and clock steps are scripted per scenario.

**Scoring** (after an 8 s warm-up):

- beat F-measure at ±70 ms against the true beats at the room's mean distance;
- tempo accuracy: the share of 100 ms samples within 4 %;
- agreement: for each beat counter value, the time between the first and the last fixture
  to flash it.

Each scenario is run twice: every node alone, and every node meshed. Three seeds each.

### (a) Pooled vs the best single microphone, and (b) agreement

Six fixtures on a ring 5–8 m from the PA, 5 % loss unless noted.

| Scenario | Best single mic F | Median single F | Pooled F (every node) | Best single tempo | Pooled tempo | Spread from 15 s p50 / p99 / max (ms) | Cold start: all agree after (s) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| A dance, quiet room (128 BPM) | 1.000 | 0.993 | **1.000** | 1.000 | **1.000** | 0 / 1 / 1 | 5.7 |
| B party, loud crowd (100 BPM, swing) | 0.671 | 0.507 | **1.000** | 0.644 | **0.999** | 0 / 1 / 1 | 11.3 |
| C talkers at two mics, one occluded (118 BPM) | 1.000 | 0.348 | **1.000** | 1.000 | **1.000** | 0 / 1 / 1 | 6.6 |
| D DJ ramp 88→132 BPM, swung hats | 0.982 | 0.935 | **0.960** | 1.000 | **1.000** | 0 / 1 / 2 | 5.9 |
| E sparse, weak kick (76 BPM), 4 mics | 0.331 | 0.242 | **0.747** | 0.187 | **0.470** | 1 / 372 / 834 | 21.8 |
| F as B on a bad mesh: 25 % loss, ±5 ms residuals | 0.717 | 0.512 | **0.993** | 0.663 | **0.991** | 1 / 3 / 10 | 15.5 |

What the table shows:

- **Pooling wins where it matters.** In B and F every pooled fixture beats the best
  microphone by ~0.3 F. In C the median microphone is useless and every pooled fixture is
  perfect. In A pooling is a wash because one microphone is already enough.
- **The spread** is 1 ms p99 at the sim's 1 ms resolution: the mesh clock error and the
  render step, not the beat layer.
- **D (tempo ramp)** pools slightly worse than its best microphone: −0.02 F, with the
  pooled envelope ~25 ms behind the beat on a 0.5 BPM/s ramp. The tracker's ramp lag is
  shared by every node; see §12.
- **E (sparse, octave-ambiguous)** more than doubles F. But its nodes keep re-voting the
  octave, so they do not agree in steady state. The test asserts agreement only where the
  pooled tempo is trackable (> 0.9). See §12.
- **Cold start** takes 6–15 s: ~4 s to fill the tracker, then octave and phase settling.

### (c) Coming and going (`churn_join_leave_partition_merge`)

The room is B's, with 10 % loss. In sequence:

- fixture 6 joins at 30 s;
- fixture 1 dies at 50 s;
- the room splits into halves {1, 2, 3} and {4, 5, 6} from 60 to 75 s.

| Seed | F (every node, its own span) | Steady spread p99 (15–30 s and 80–88 s) | Join: agrees after | Merge: agrees after | Each half during the split, p99 |
| --- | --- | --- | --- | --- | --- |
| 1 | 0.976 | 2 ms | 0.5 s | 1.7 s | 12 ms |
| 2 | 0.998 | 3 ms | 0.5 s | 1.1 s | 3 ms |
| 3 | 1.000 | 8 ms | 0.5 s | 0.5 s | 2 ms |

"Agrees" means every shared beat is within 10 ms for the following 5 s.

During the split, half {2, 3} has two microphones in the loud room, where a single
microphone scores F ≈ 0.5. Its two fixtures agree less tightly (12 ms p99 in seed 1).

### Other music (`a_node_hearing_other_music_forms_its_own_group`)

Fixture 6 hears a 140 BPM four-on-the-floor song from the next room, and only that.

| Seed | Room F / tempo | Room spread p99 from 15 s | Odd fixture F from 20 s (alone: same mic, no mesh) |
| --- | --- | --- | --- |
| 1 | 0.990 / 0.993 | 2 ms | 0.960 (0.963) |
| 2 | 1.000 / 1.000 | 1 ms | 0.913 (0.947) |

The room is not dragged. The odd fixture keeps its own song once it leaves the group, which
takes 5 s. Its F before that is lower: it flashes the room's beat for those seconds.

### Mesh clock step (`rides_through_a_mesh_clock_step`)

Fixture 3's mesh clock is 80 ms off until mesh time steps it right at 40 s.

| Seed | Spread before the step, p50 | Agrees again after | Spread from 50 s, p99 | Fixture 3's shortest beat interval / period, 30–60 s |
| --- | --- | --- | --- | --- |
| 1 | 80 ms | 1.3 s | 1 ms | 0.99 |
| 2 | 80 ms | 2.5 s | 1 ms | 0.99 |
| 3 | 80 ms | 1.9 s | 1 ms | 0.99 |

The 80 ms before the step is mesh time's error: fixture 3 renders on its own wrong clock,
and no beat layer can know. After the step, no beat is skipped, doubled or compressed. The
counter is asserted to advance by exactly 1 per beat.

### Unit tests

`//firmware/beat_mesh:beat_mesh_test`:

- wire round trips and worst-case sizes;
- trig accuracy;
- the tracker locks 72–174 BPM, and noise stays at low confidence;
- conductor continuity and convergence;
- renderer determinism and monotonic blends;
- a lone node locks and sends nothing;
- three meshed nodes render the same phase within 1 ms;
- a 7.3 s clock step keeps the lock with no phase jump;
- node sizes.

`//firmware/player_app:beat_pool_test` drives the whole C ABI end to end: uniforms, feed,
poll, tx, rx and a clock step. `//firmware/mesh:mesh_test`'s two-hop 802.11 test checks
that `send_local` reaches both neighbours exactly once.

## 9. CPU, RAM and flash

**RAM.** Measured: `size_of`, and `nm` on the `-c opt` C6 image.

| | C6 player (mesh, 7 streams) | C3 badge (no mesh, 1 stream) |
| --- | --- | --- |
| Node, in the heap block | 9.0 KB | 6.4 KB |
| …of which tracker scratch (one per node) | 3.4 KB | 3.4 KB |
| …pool (7 × 384 B rings + tracker) | 3.9 KB | 1.3 KB |
| …own-mic tracker (solo detection; skipped with 1 stream) | 0.8 KB | (0.8 KB, unused) |
| The rest of the block (packet rings, snapshots) | 1.7 KB | 1.7 KB (the mesh rings are unused) |
| Statics | ~20 B | ~20 B |
| Stack of a node pass | consensus ~0.7 KB + tracker frames; well inside the mesh tick's 14 KB (painted high water ~6.6 KB) | the audio task's |

A fixture without a microphone pays only those statics until an effect that reads the
beat's uniforms runs while a neighbour sends one. Then it takes the block (7,648 B), if the
heap can spare it: what a connecting app, Wi-Fi, Bluetooth and the mesh may still ask for
stays free (`mesh_disc_pause.h` `spare_for`). If it can't, the effect runs on without a beat
and the fixture asks again every 5 s. The block goes back 5 s after no effect reads the beat,
or when the mesh ends.

**CPU.** Estimated; needs a hardware measurement (§11). On the host, a 7-node mesh costs
1.7 µs per node-hop (`node::tests::cost_per_hop`, `--ignored`, `-c opt`). On the C6 (RV32IMAC at 160 MHz, no FPU,
soft float), counting operations:

| Work | Rate | Estimated C6 cost |
| --- | --- | --- |
| Tracker ACF (~170 k integer MACs) | every 250 ms, × 2 trackers on a C6 (pool + own mic) | ~6 M cycles/s |
| Pool lag estimation (7 streams × 13 lags × 300 hops) | 1 Hz | ~3 M cycles/s, soft float + i64 |
| Fusing (7 streams, interpolated) | 100 Hz | ~0.6 M cycles/s |
| Consensus (≤ 17 inputs, trig in soft float) | 4 Hz | ~0.7 M cycles/s |
| OSS, wire, renderer | 100 Hz / 4 Hz / per frame | < 0.5 M cycles/s |
| **Total** | | **~11 M cycles/s ≈ 7 % of one core** (C3: one tracker, one stream, ~3 %) |

The worst burst is one ACF analysis, ~0.85 M cycles ≈ 5 ms. It comes every 250 ms per
tracker, on whichever task runs the node.

**Flash.**

- **Beat code:** ~30.5 KB on the C6 image (`splanc_beat` + `beat_ffi`, `nm`). The crate
  is built for size on ESP targets, and its generic node is instantiated in-crate
  (`fw::MeshNode`, `fw::SoloNode`), not in the O3 player crate (which cost 4.7 KB more).
- **Only boards with a microphone listen.** A mesh player without one links
  `FollowerNode` (`Node<0>`): no onset pool and no tracker in the image. It receives
  its neighbours' beat models, joins their consensus, renders the agreed beat and
  gossips its own oscillator, but never sends onsets. Listening players (splanc.mini)
  link `:player_ffi_listen` (`--cfg=lm_beat_listen`, `MeshNode`). In the generic C6
  image the beat is then ~18 KB (`splanc_beat` 12 KB, `beat_ffi` 6 KB).
- **Room in the app slot:** splanc.mini has its own 8 MiB OTA layout (4992K slot;
  ota.md). The generic C6 image is 2,309,664 B, still 15.9 KB over the 4 MiB layout's
  2304K-minus-64K cap: open (see the PR).
- On the C3, the node is linked only once the audio front end calls `feed_onset`.

## 10. Firmware integration

**`firmware/beat_mesh`** (`splanc_beat`): `no_std`, zero dependencies, no heap.

| File | What it holds |
| --- | --- |
| `oss.rs` | onset strength signal |
| `tracker.rs` | tempo and phase tracker |
| `pool.rs` | the pool of streams |
| `conductor.rs` | oscillator segments |
| `render.rs` | the renderer |
| `node.rs` | leaderless node: consensus, coupling, counter, adoption, solo, clock steps, wire bodies |
| `wire.rs` | messages, records, asserted budgets |
| `fmath.rs` | soft-float-friendly math, trig in turns |
| `fw.rs` | concrete firmware nodes |

**`firmware/player_app/beat_ffi.rs`** (in every `player_ffi` variant):

- **Audio side:** `feed_onset` (re-exported as `beat_mesh::feed_onset`;
  C: `lm_beat_feed_onset`) and `mesh_time_us` (C: `lm_beat_mesh_time_us`).
- **Mesh side:** `lm_beat_poll`, `lm_beat_rx` and `lm_beat_tx`.
- **Render side:** `frame_out`.
- **Concurrency.** Everything but `frame_out` runs on the loop task: the microphone's hops
  (drained there), the mesh and the diagnostics. The render task gets the renderer through
  a seqlock; a flag keeps the block from being freed while it is inside.
- **Allocation.** The node, the packet rings and the snapshots are one block from the heap
  (`heap_spare.rs`), made and freed as §9 says; a microphone keeps it for good.
  - Without it the beat is silently absent: the uniforms keep their UI values and
    `audio_beat_conf` is 0.

**`uniform_pool.rs`:**

- `BEAT_ENTRIES` sit after the clock's entries and before the dynamic ones.
- They are read at render time only when bound, at the frame's mesh time.

**`mesh_ffi.rs`:**

- `Event::Packet` on `Port::Beat` calls `lm_beat_rx`.
- After the tick, `beat()` calls `lm_beat_poll` with the offset (0 unless member and
  synced), then drains `lm_beat_tx` into `send_local`.
- MESH OFF puts the beat back on local time.
- Host stubs live in `mesh_ffi.rs`. The P4's C6 front end (`relay_main.cpp`) gets C
  stubs: it has no microphone and no beat.

**`splanc_mesh`:**

- `Port::Beat = 28`;
- `MeshStack::send_local` (hop limit 0);
- mesh.md §5.3 updated.

## 11. What needs hardware

- **CPU and stack.**
  - Cycle counts per hop and per analysis burst, on the C6 and the C3.
  - The stack high water of the task that calls `feed_onset`, and of the mesh tick stack
    with the beat's pass.
  - Whether a 5 ms burst on the audio task is acceptable, or the two trackers' analyses
    should be staggered or moved off it.
- **Real microphones.**
  - The latency-compensation residual between fixtures. The sim assumes ±2–5 ms; the lag
    estimator absorbs up to ±60 ms.
  - Real crowds and real rooms (reverb is not simulated).
  - Whether the SNR weights rank microphones the way an ear would.
- **The radio.**
  - Delivery and airtime of 77 B bodies at 1/6 Mb/s with 6+ fixtures, alongside live
    control.
  - That hop-limit-0 packets are never relayed on the real backhaul.
- **Agreement on real fixtures.** Measure with photodiodes or timestamped serial: the
  < 10 ms target, across a real MESH ON join (a multi-second step), the forming phase, and
  a partition and merge.
- **Heap.** The 9 KB allocation on a C6 player with large LED configs. Allocation failure
  is handled, but whether it happens is not known.

## 12. Open questions for the owner

1. **Airtime at 32 fixtures on 1 Mb/s (19 %).** Options:
   - accept it, since adaptive rates make it ~4 %;
   - drop to 2 Hz when more than 16 neighbours are heard;
   - send `Onsets` only from fixtures that some neighbour actually pools.
2. **Flash.** +30 KB leaves the splanc.mini image 22 KB short of its slot.
3. **Who runs the node on the C6.** Today it is whichever of the audio task and loopTask
   gets there first; on the C3, the audio task. Should the audio task only enqueue, and
   loopTask always run the node? That would mean a periodic caller on the C3 too.
4. **Beat on the P4.** Its C6 front end stubs the beat out. Carrying the beat over the link
   to the P4 is a follow-up.
5. **Trust.** `BEAT` is not admin-class. Any member can pull the room's beat, as it can by
   playing loud music. Acceptable?
6. **Tempo ramps (D).** Pooled is 0.02 F below the best microphone. Spend effort on ramp
   tracking: a second-order period estimate in the tracker, or a shorter ACF window when
   the tempo is moving?
7. **Sparse, octave-ambiguous music (E).** Pooling doubles F, but nodes keep re-voting
   the octave and do not agree. Options:
   - freeze the octave once the room has agreed on one for N seconds;
   - expose low confidence and let effects fade.
8. **Tempo range and prior.** The prior is 60–182 BPM, centred on 120 BPM. Drum and bass
   (~174) resolves to half time (87). Is that the preferred reading?
9. **The audio front end.** It must stamp hops on mesh time with latency compensation,
   using `beat_mesh::mesh_time_us`. Both pieces of work also add fixed entries to
   `uniform_pool.rs`, which needs a coordinated merge.
