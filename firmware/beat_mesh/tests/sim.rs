//! Does pooling the mesh's microphones beat the best single one? (beat-mesh.md §8)
//!
//! Each scenario renders one song through a room to N microphones, then runs the same
//! streams twice: every node alone (a pool of one), and every node meshed (each pooling its
//! neighbours' streams and coupled to their clocks; no node is special). Scored after an 8 s warm-up:
//! - beat F-measure at ±70 ms against the true beats (as heard at the room's mean
//!   distance from the PA);
//! - tempo accuracy: the share of 100 ms samples with the rendered BPM within 4 %;
//! - agreement: for each beat, the spread between the first and last fixture to flash it.
//!
//! `BEAT_SIM_VERBOSE=1` prints per-node detail.

mod simlib;

use simlib::*;

const WARM_S: f64 = 8.0;
/// Steady state for agreement: after the cold start has converged.
const STEADY_S: f64 = 15.0;

struct Scenario {
    name: &'static str,
    song: Song,
    room: Room,
}

fn mics(pos: &[(f64, f64)], noise: f64, crowd_rate: f64, crowd_amp: f64) -> Vec<Mic> {
    pos.iter().map(|&p| Mic { pos: p, occluded: false, noise, crowd_rate, crowd_amp }).collect()
}

/// Six fixtures around a dance floor, 5–8 m from the PA (lags 15–24 ms): no fixture is next
/// to the PA, so no microphone is obviously the one to trust.
const SIX: [(f64, f64); 6] = [(5.0, 0.0), (2.0, 6.0), (-5.5, 3.0), (-4.0, -5.0), (3.0, -6.5), (7.0, 4.0)];

fn song(bpm0: f64, bpm1: f64, swing: f64, four: bool, kick: f64) -> Song {
    Song { bpm0, bpm1, swing, four_on_floor: four, kick, breakdowns: vec![], dur_s: 90.0 }
}

fn scenarios() -> Vec<Scenario> {
    let mut v = Vec::new();
    v.push(Scenario {
        name: "A dance, quiet room (128 BPM)",
        song: Song { breakdowns: vec![(48.0, 56.0)], ..song(128.0, 128.0, 0.0, true, 1.0) },
        room: Room { mics: mics(&SIX, 0.05, 2.0, 0.2), talkers: vec![], residual_us: 2000.0, mesh_err_us: 50.0, loss: 0.05 },
    });
    v.push(Scenario {
        name: "B party, loud crowd (100 BPM, swing)",
        song: song(100.0, 100.0, 0.08, false, 0.9),
        room: Room { mics: mics(&SIX, 0.15, 7.0, 0.6), talkers: vec![], residual_us: 2000.0, mesh_err_us: 50.0, loss: 0.05 },
    });
    let mut m = mics(&SIX, 0.12, 5.0, 0.45);
    m[2].occluded = true;
    v.push(Scenario {
        name: "C talkers at two mics, one occluded (118 BPM)",
        song: song(118.0, 118.0, 0.0, false, 0.9),
        room: Room {
            mics: m,
            talkers: vec![
                Talker { pos: (2.4, 6.0), amp: 0.9, duty: 0.7 },
                Talker { pos: (3.4, -6.5), amp: 0.9, duty: 0.7 },
            ],
            residual_us: 2000.0,
            mesh_err_us: 50.0,
            loss: 0.05,
        },
    });
    v.push(Scenario {
        name: "D DJ ramp 88->132 BPM, swung hats",
        song: song(88.0, 132.0, 0.12, true, 0.9),
        room: Room { mics: mics(&SIX, 0.12, 5.0, 0.45), talkers: vec![], residual_us: 2000.0, mesh_err_us: 50.0, loss: 0.05 },
    });
    v.push(Scenario {
        name: "E sparse, weak kick (76 BPM), 4 mics",
        song: song(76.0, 76.0, 0.0, false, 0.45),
        room: Room { mics: mics(&SIX[..4], 0.2, 6.0, 0.5), talkers: vec![], residual_us: 2000.0, mesh_err_us: 50.0, loss: 0.05 },
    });
    v.push(Scenario {
        name: "F as B on a bad mesh: 25 % loss, ±5 ms residuals",
        song: song(100.0, 100.0, 0.08, false, 0.9),
        room: Room { mics: mics(&SIX, 0.15, 7.0, 0.6), talkers: vec![], residual_us: 5000.0, mesh_err_us: 150.0, loss: 0.25 },
    });
    v
}

fn verbose() -> bool {
    std::env::var("BEAT_SIM_VERBOSE").is_ok()
}

struct Row {
    name: &'static str,
    best_f: f64,
    med_f: f64,
    pooled_f: f64,
    best_tempo: f64,
    pooled_tempo: f64,
    p50: f64,
    p99: f64,
    max: f64,
    /// Seconds from power-on until every node agrees within 10 ms (worst seed).
    cold: f64,
}

fn mean(v: &[f64]) -> f64 {
    v.iter().sum::<f64>() / v.len() as f64
}

fn run_scenario(s: &Scenario, seeds: &[u64]) -> Row {
    let (mut best_f, mut med_f, mut pooled_f, mut best_t, mut pooled_t) = (vec![], vec![], vec![], vec![], vec![]);
    let mut all_spreads = vec![];
    let mut colds = vec![];
    for &seed in seeds {
        let mut rng = Rng::new(seed);
        let st = streams(&s.song, &s.room, &mut rng);
        let ref_delay = st.iter().map(|x| x.delay_us).sum::<f64>() / st.len() as f64 * 1e-6;
        let end = s.song.dur_s - 2.0; // the recording stops at dur_s: score up to 2 s before
        let alone = RunCfg { streams: &st, room: &s.room, mesh: false, net: Net::default(), dur_s: end, seed, trace: None };
        let (tr_alone, _) = run(&alone);
        let mut singles: Vec<Score> = tr_alone.iter().map(|t| score(t, &s.song, ref_delay, WARM_S, end)).collect();
        let trace = std::env::var("BEAT_SIM_TRACE").is_ok().then_some((&s.song, ref_delay));
        let meshed = RunCfg { mesh: true, trace, ..alone };
        let (tr_mesh, nodes) = run(&meshed);
        let pooled: Vec<Score> = tr_mesh.iter().map(|t| score(t, &s.song, ref_delay, WARM_S, end)).collect();
        let refs: Vec<&Trace> = tr_mesh.iter().collect();
        // Agreement in steady state: from STEADY_S (the cold start's acquisition is
        // reported separately, as the time until the nodes first agree).
        let sp = spreads(&refs, STEADY_S, end);
        let cold = convergence(&refs, 0.0, end, 10.0, 5.0);
        if verbose() {
            println!("{} seed {seed}:", s.name);
            let bad: Vec<(f64, f64)> = spread_series(&refs, WARM_S, end).into_iter().filter(|x| x.1 >= 10.0).collect();
            println!("  {} beats spread >= 10 ms; first: {:?}", bad.len(), &bad[..bad.len().min(12)]);
            for (i, tr) in tr_mesh.iter().enumerate() {
                let near: Vec<(f64, u32)> = tr.beats.iter().cloned().filter(|b| bad.first().is_some_and(|x| (b.0 - x.0).abs() < 1.5)).collect();
                println!("  node {} beats near first: {:?}", i + 1, near);
            }
            for (i, (a, b)) in singles.iter().zip(&pooled).enumerate() {
                println!(
                    "  node {}: alone F {:.3} tempo {:.3} | meshed F {:.3} tempo {:.3} | stats {:?}",
                    i + 1,
                    a.f,
                    a.tempo,
                    b.f,
                    b.tempo,
                    nodes[i].stats
                );
            }
        }
        singles.sort_by(|a, b| b.f.partial_cmp(&a.f).unwrap());
        best_f.push(singles[0].f);
        med_f.push(singles[singles.len() / 2].f);
        best_t.push(singles.iter().map(|x| x.tempo).fold(0.0, f64::max));
        pooled_f.push(mean(&pooled.iter().map(|x| x.f).collect::<Vec<_>>()));
        pooled_t.push(mean(&pooled.iter().map(|x| x.tempo).collect::<Vec<_>>()));
        all_spreads.extend(sp);
        colds.push(cold.unwrap_or(f64::INFINITY));
    }
    all_spreads.sort_by(|a, b| a.partial_cmp(b).unwrap());
    Row {
        name: s.name,
        best_f: mean(&best_f),
        med_f: mean(&med_f),
        pooled_f: mean(&pooled_f),
        best_tempo: mean(&best_t),
        pooled_tempo: mean(&pooled_t),
        p50: pct(&all_spreads, 0.5),
        p99: pct(&all_spreads, 0.99),
        max: pct(&all_spreads, 1.0),
        cold: colds.iter().cloned().fold(0.0, f64::max),
    }
}

#[test]
fn pooled_beats_the_best_single_mic() {
    let only = std::env::var("BEAT_SIM_ONLY").ok();
    let seeds: Vec<u64> = match std::env::var("BEAT_SIM_SEEDS") {
        Ok(v) => v.split(',').map(|x| x.parse().unwrap()).collect(),
        Err(_) => vec![1, 2, 3],
    };
    let rows: Vec<Row> = scenarios()
        .iter()
        .filter(|s| only.as_ref().is_none_or(|o| s.name.starts_with(o.as_str())))
        .map(|s| run_scenario(s, &seeds))
        .collect();
    println!();
    println!("| Scenario | Best single mic F | Median single F | Pooled F | Best single tempo | Pooled tempo | Spread from 15 s p50 / p99 / max (ms) | Cold start: agree after (s) |");
    println!("| --- | --- | --- | --- | --- | --- | --- | --- |");
    for r in &rows {
        println!(
            "| {} | {:.3} | {:.3} | **{:.3}** | {:.3} | **{:.3}** | {:.1} / {:.1} / {:.1} | {:.1} |",
            r.name, r.best_f, r.med_f, r.pooled_f, r.best_tempo, r.pooled_tempo, r.p50, r.p99, r.max, r.cold
        );
    }
    for r in &rows {
        assert!(r.pooled_f >= r.best_f - 0.03, "{}: pooled F {:.3} < best single {:.3}", r.name, r.pooled_f, r.best_f);
        // Agreement is a steady-state promise: where the room's tempo is trackable at all
        // (E's isn't: its tempo is ambiguous by an octave, and nodes re-vote it).
        if r.pooled_tempo > 0.9 {
            assert!(r.p99 < 10.0, "{}: render spread p99 {:.1} ms", r.name, r.p99);
        }
    }
    let gain = mean(&rows.iter().map(|r| r.pooled_f - r.best_f).collect::<Vec<_>>());
    assert!(gain > 0.02, "mean F gain over the best single mic {gain:.3}");
}

fn party_room(loss: f64) -> (Song, Room) {
    let song = song(100.0, 100.0, 0.08, false, 0.9);
    let room = Room { mics: mics(&SIX, 0.15, 7.0, 0.6), talkers: vec![], residual_us: 2000.0, mesh_err_us: 50.0, loss };
    (song, room)
}

/// Fixtures coming and going: node 6 joins at 30 s, node 1 leaves at 50 s, the room splits
/// in two halves from 60 to 75 s, 10 % loss throughout.
#[test]
fn churn_join_leave_partition_merge() {
    let (song, room) = party_room(0.10);
    println!();
    println!("| Seed | F (all nodes, mean) | Steady spread p99 (ms) | Join: converged after (s) | Merge: converged after (s) | Halves' spread during the split p99 (ms) |");
    println!("| --- | --- | --- | --- | --- | --- |");
    for seed in [1u64, 2, 3] {
        let mut rng = Rng::new(seed);
        let st = streams(&song, &room, &mut rng);
        let rd = st.iter().map(|x| x.delay_us).sum::<f64>() / st.len() as f64 * 1e-6;
        let net = Net { partition: Some((60.0, 75.0, vec![0, 0, 0, 1, 1, 1])), death: Some((0, 50.0)), join: Some((5, 30.0)), clock_step: None };
        let cfg = RunCfg { streams: &st, room: &room, mesh: true, net, dur_s: song.dur_s, seed, trace: None };
        let (tr, _) = run(&cfg);
        let f: Vec<f64> = tr
            .iter()
            .enumerate()
            .map(|(i, t)| {
                let (a, b) = match i {
                    0 => (WARM_S, 50.0),
                    5 => (40.0, 90.0),
                    _ => (WARM_S, 90.0),
                };
                score(t, &song, rd, a, b).f
            })
            .collect();
        // Steady windows: before the join, and after the merge has settled.
        let all5: Vec<&Trace> = tr[..5].iter().collect();
        let after: Vec<&Trace> = tr[1..].iter().collect();
        let mut steady: Vec<f64> = spreads(&all5, STEADY_S, 30.0);
        steady.extend(spreads(&after, 80.0, 90.0));
        steady.sort_by(|a, b| a.partial_cmp(b).unwrap());
        let join = convergence(&[&tr[1], &tr[5]], 30.0, 50.0, 10.0, 5.0);
        let merge = convergence(&after, 75.0, 90.0, 10.0, 5.0);
        let mut halves = spreads(&tr[1..3].iter().collect::<Vec<_>>(), 62.0, 75.0);
        halves.extend(spreads(&tr[3..].iter().collect::<Vec<_>>(), 62.0, 75.0));
        halves.sort_by(|a, b| a.partial_cmp(b).unwrap());
        if verbose() {
            for (name, set) in [("half A", &tr[1..3]), ("half B", &tr[3..])] {
                let bad: Vec<(f64, f64)> =
                    spread_series(&set.iter().collect::<Vec<_>>(), 55.0, 80.0).into_iter().filter(|x| x.1 >= 10.0).collect();
                println!("  {name}: {} beats >= 10 ms: {:?}", bad.len(), &bad[..bad.len().min(10)]);
            }
        }
        println!(
            "| {seed} | {:.3} | {:.1} | {} | {} | {:.1} |",
            mean(&f),
            pct(&steady, 0.99),
            join.map_or("never".into(), |x| format!("{x:.1}")),
            merge.map_or("never".into(), |x| format!("{x:.1}")),
            pct(&halves, 0.99)
        );
        assert!(mean(&f) > 0.9, "seed {seed}: F {f:?}");
        assert!(pct(&steady, 0.99) < 10.0, "seed {seed}: steady spread");
        assert!(join.is_some_and(|x| x < 5.0), "seed {seed}: join {join:?}");
        assert!(merge.is_some_and(|x| x < 8.0), "seed {seed}: merge {merge:?}");
        // Each half is a smaller room: two or three mics in the loud crowd (a single mic
        // there scores F ~0.5). Its nodes still agree, less tightly; see beat-mesh.md.
        assert!(pct(&halves, 0.99) < 50.0, "seed {seed}: halves");
    }
}

/// One fixture hears different music (the next room, 140 BPM): it must not drag the room's
/// beat, and must keep its own.
#[test]
fn a_node_hearing_other_music_forms_its_own_group() {
    let (song, room) = party_room(0.05);
    let other = Song { bpm0: 140.0, bpm1: 140.0, four_on_floor: true, swing: 0.0, ..song.clone() };
    for seed in [1u64, 2] {
        let mut rng = Rng::new(seed);
        let mut st = streams(&song, &room, &mut rng);
        let rd = st.iter().map(|x| x.delay_us).sum::<f64>() / st.len() as f64 * 1e-6;
        // Node 6 hears only the other room (its own mic, the same noise).
        let lone = Room { mics: vec![room.mics[5].clone()], talkers: vec![], residual_us: 2000.0, mesh_err_us: 50.0, loss: 0.05 };
        st[5] = streams(&other, &lone, &mut rng).remove(0);
        let cfg = RunCfg { streams: &st, room: &room, mesh: true, net: Net::default(), dur_s: song.dur_s, seed, trace: None };
        let (tr, _) = run(&cfg);
        let (tr_alone, _) = run(&RunCfg { mesh: false, ..cfg });
        let odd_alone = score(&tr_alone[5], &other, st[5].delay_us * 1e-6, WARM_S, 90.0);
        let room_f = mean(&tr[..5].iter().map(|t| score(t, &song, rd, WARM_S, 90.0).f).collect::<Vec<_>>());
        let room_tempo = mean(&tr[..5].iter().map(|t| score(t, &song, rd, WARM_S, 90.0).tempo).collect::<Vec<_>>());
        let odd = score(&tr[5], &other, st[5].delay_us * 1e-6, WARM_S, 90.0);
        println!(
            "other music, seed {seed}: room F {room_f:.3} tempo {room_tempo:.3}; the odd node on its own song F {:.3} tempo {:.3} (alone: F {:.3} tempo {:.3})",
            odd.f, odd.tempo, odd_alone.f, odd_alone.tempo
        );
        assert!(room_f > 0.95 && room_tempo > 0.95, "room dragged: F {room_f}");
        // Scored from 20 s: the odd node needs 5 s of disagreement to leave the group.
        let odd_late = score(&tr[5], &other, st[5].delay_us * 1e-6, 20.0, 90.0);
        let odd_alone_late = score(&tr_alone[5], &other, st[5].delay_us * 1e-6, 20.0, 90.0);
        assert!(odd_late.f >= odd_alone_late.f - 0.05, "odd node lost its song: F {} vs alone {}", odd_late.f, odd_alone_late.f);
        let spread = spreads(&tr[..5].iter().collect::<Vec<_>>(), STEADY_S, 90.0);
        println!("  the room's spread from 15 s: p99 {:.1} ms; the odd node from 20 s: F {:.3} (alone {:.3})", pct(&spread, 0.99), odd_late.f, odd_alone_late.f);
        assert!(pct(&spread, 0.99) < 10.0, "room spread");
    }
}

/// A node's mesh clock is 80 ms off (it joined on a bad estimate) until mesh time steps it
/// right at 40 s. Its beat must ride through: no skipped or doubled beat, no jump, and back
/// in agreement with the room soon after.
#[test]
fn rides_through_a_mesh_clock_step() {
    let (song, room) = party_room(0.05);
    println!();
    println!("| Seed | Spread before the step p50 (ms) | Agree again after (s) | Spread from 50 s p99 (ms) | Stepped node: shortest beat / period |");
    println!("| --- | --- | --- | --- | --- |");
    for seed in [1u64, 2, 3] {
        let mut rng = Rng::new(seed);
        let st = streams(&song, &room, &mut rng);
        let net = Net { clock_step: Some((2, 40.0, 80_000)), ..Net::default() };
        let cfg = RunCfg { streams: &st, room: &room, mesh: true, net, dur_s: song.dur_s - 2.0, seed, trace: None };
        let (tr, _) = run(&cfg);
        let all: Vec<&Trace> = tr.iter().collect();
        let before = spreads(&all, 20.0, 40.0);
        let again = convergence(&all, 40.0, 88.0, 10.0, 5.0);
        let after = spreads(&all, 50.0, 88.0);
        let period = 60.0 / 100.0;
        let b = &tr[2].beats;
        let shortest = b
            .windows(2)
            .filter(|w| w[0].0 > 30.0 && w[1].0 < 60.0)
            .map(|w| {
                assert_eq!(w[1].1, w[0].1 + 1, "seed {seed}: counter skipped or repeated at {}", w[1].0);
                w[1].0 - w[0].0
            })
            .fold(f64::MAX, f64::min);
        println!(
            "| {seed} | {:.1} | {} | {:.1} | {:.2} |",
            pct(&before, 0.5),
            again.map_or("never".into(), |x| format!("{x:.1}")),
            pct(&after, 0.99),
            shortest / period
        );
        assert!(again.is_some_and(|x| x < 6.0), "seed {seed}: {again:?}");
        assert!(pct(&after, 0.99) < 10.0, "seed {seed}");
        assert!(shortest > 0.6 * period, "seed {seed}: a beat {shortest:.3} s after the last");
    }
}
