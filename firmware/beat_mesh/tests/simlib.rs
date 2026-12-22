//! The room simulation behind beat-mesh.md §8: synthetic music through a room to N
//! microphones, each node's onset stream (the audio contract's `feed_onset` inputs), the
//! mesh between them (delay, loss, partitions, joins, deaths, clock steps), and the scoring.
//!
//! What it models, and why each piece is there:
//! - **Music**: beats from a tempo curve (constant, or a DJ's ramp), kick / snare / swung
//!   hi-hats / syncopated notes with a few ms of human timing jitter, optional breakdowns
//!   with no kick. Flux is split into all-band and low-band (< 200 Hz) like the contract.
//! - **The room**: one PA at the origin; each mic hears it after d / 343 m/s and attenuated
//!   with distance; an occluded mic loses most of the highs (a body or a column in the way).
//! - **Independent noise per mic**: a background flux floor, crowd onsets (claps, shouts,
//!   glasses) as a Poisson process per mic, and talkers: speech-like syllable bursts at a
//!   position, loud at the mic next to them and attenuated at the rest.
//! - **Timing errors**: each node's hops have their own phase; each node stamps them with a
//!   constant residual (latency compensation error and mesh clock error); its mesh clock is
//!   off by up to ±`mesh_err_us` when it renders.
//! - **The mesh**: every packet is broadcast with 3–30 ms delivery delay and independent loss
//!   per receiver; partitions cut groups apart; a node can die.

#![allow(dead_code)]

use splanc_beat::node::Node;

/// Streams each simulated node pools (the firmware's C6 figure).
pub const S: usize = splanc_beat::pool::FW_STREAMS;
pub type SimNode = Node<S>;

pub const HOP: i64 = 10_000;

pub struct Rng(u64);

impl Rng {
    pub fn new(seed: u64) -> Rng {
        Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1)
    }
    pub fn next(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x >> 12;
        x ^= x << 25;
        x ^= x >> 27;
        self.0 = x;
        x.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }
    pub fn f(&mut self) -> f64 {
        (self.next() >> 11) as f64 / (1u64 << 53) as f64
    }
    pub fn range(&mut self, a: f64, b: f64) -> f64 {
        a + (b - a) * self.f()
    }
    pub fn gauss(&mut self) -> f64 {
        let u = self.f().max(1e-12);
        let v = self.f();
        (-2.0 * u.ln()).sqrt() * (2.0 * std::f64::consts::PI * v).cos()
    }
    pub fn exp(&mut self, mean: f64) -> f64 {
        -mean * self.f().max(1e-12).ln()
    }
}

#[derive(Clone)]
pub struct Song {
    pub bpm0: f64,
    pub bpm1: f64,
    /// Off-beat 8th delay as a fraction of a beat (0 straight, 1/6 triplet swing).
    pub swing: f64,
    /// Kick on every beat (dance) or on 1 and 3 (backbeat).
    pub four_on_floor: bool,
    pub kick: f64,
    /// (start, end) seconds with no kick.
    pub breakdowns: Vec<(f64, f64)>,
    pub dur_s: f64,
}

impl Song {
    pub fn bpm_at(&self, t: f64) -> f64 {
        self.bpm0 + (self.bpm1 - self.bpm0) * (t / self.dur_s).clamp(0.0, 1.0)
    }

    /// Beat times (s) at the source.
    pub fn beats(&self) -> Vec<f64> {
        let mut v = Vec::new();
        let mut t = 0.5;
        while t < self.dur_s {
            v.push(t);
            t += 60.0 / self.bpm_at(t);
        }
        v
    }

    /// Source events: (time s, all-band flux, low-band flux).
    pub fn events(&self, rng: &mut Rng) -> Vec<(f64, f64, f64)> {
        let beats = self.beats();
        let mut ev = Vec::new();
        for (j, w) in beats.windows(2).enumerate() {
            let (t, p) = (w[0], w[1] - w[0]);
            let jit = |r: &mut Rng| 0.004 * r.gauss();
            let bar = j % 4;
            let breakdown = self.breakdowns.iter().any(|&(a, b)| t >= a && t < b);
            if !breakdown && (self.four_on_floor || bar == 0 || bar == 2) {
                let a = self.kick * rng.range(0.85, 1.0);
                ev.push((t + jit(rng), 0.5 * a, a));
            }
            if bar == 1 || bar == 3 {
                ev.push((t + jit(rng), 0.9 * rng.range(0.8, 1.0), 0.12));
            }
            // Hats: the beat and the (swung) off-beat.
            ev.push((t + jit(rng), 0.22 * rng.range(0.7, 1.0), 0.0));
            ev.push((t + (0.5 + self.swing) * p + jit(rng), 0.28 * rng.range(0.7, 1.0), 0.0));
            // Syncopated notes on the 16th grid (melody, bass), ~1.5 per second.
            for s in 0..4 {
                if rng.f() < 1.5 * p / 4.0 {
                    let a = rng.range(0.2, 0.7);
                    ev.push((t + s as f64 * p / 4.0 + jit(rng), a, 0.4 * a * rng.f()));
                }
            }
        }
        ev
    }
}

#[derive(Clone)]
pub struct Talker {
    pub pos: (f64, f64),
    /// Syllable loudness (all-band flux at 1 m).
    pub amp: f64,
    /// Fraction of time talking.
    pub duty: f64,
}

#[derive(Clone)]
pub struct Mic {
    pub pos: (f64, f64),
    pub occluded: bool,
    /// Background flux floor (std of the per-hop noise).
    pub noise: f64,
    /// Crowd onsets per second at this mic, and their mean loudness.
    pub crowd_rate: f64,
    pub crowd_amp: f64,
}

pub struct Room {
    pub mics: Vec<Mic>,
    pub talkers: Vec<Talker>,
    /// ± range of each node's constant time-stamp residual (µs).
    pub residual_us: f64,
    /// ± range of each node's mesh-time error when it renders (µs).
    pub mesh_err_us: f64,
    /// Packet loss per receiver.
    pub loss: f64,
}

pub fn dist(a: (f64, f64), b: (f64, f64)) -> f64 {
    ((a.0 - b.0).powi(2) + (a.1 - b.1).powi(2)).sqrt()
}

/// One node's hop stream: (capture time µs as stamped, onset, low_flux, level).
pub struct Stream {
    pub hops: Vec<(i64, f32, f32, f32)>,
    /// Propagation delay from the PA (µs).
    pub delay_us: f64,
}

const KERNEL: [f64; 3] = [1.0, 0.4, 0.15];

fn splat(on: &mut [f64], low: &mut [f64], h0: f64, t: f64, b: f64, l: f64) {
    let x = (t - h0) / (HOP as f64 * 1e-6);
    if x < 0.0 {
        return;
    }
    let n0 = x.floor() as usize;
    let fr = x - n0 as f64;
    // An onset inside hop n0..n0+1 shows in the flux of the hop that ends after it.
    for (k, kv) in KERNEL.iter().enumerate() {
        for (idx, w) in [(n0 + 1 + k, 1.0 - fr), (n0 + 2 + k, fr)] {
            if idx < on.len() {
                on[idx] += (b + l) * kv * w;
                low[idx] += l * kv * w;
            }
        }
    }
}

/// Render what each mic's audio front end would report.
pub fn streams(song: &Song, room: &Room, rng: &mut Rng) -> Vec<Stream> {
    let events = song.events(rng);
    let n_hops = (song.dur_s * 100.0) as usize;
    // Talker syllables (shared by every mic; each hears them at its own distance).
    let mut syll: Vec<(usize, f64, f64)> = Vec::new();
    for (ti, tk) in room.talkers.iter().enumerate() {
        let mut t = 0.0;
        let mut talking = rng.f() < tk.duty;
        let mut until = rng.exp(4.0);
        while t < song.dur_s {
            if t > until {
                talking = rng.f() < tk.duty;
                until = t + rng.exp(4.0);
            }
            if talking {
                syll.push((ti, t, tk.amp * rng.range(0.5, 1.3)));
            }
            t += rng.range(0.12, 0.3);
        }
    }
    room.mics
        .iter()
        .map(|m| {
            let d = dist(m.pos, (0.0, 0.0));
            let delay = d / 343.0;
            let g = 1.0 / (1.0 + d / 3.0);
            let (gb, gl) = if m.occluded { (0.15 * g, 0.5 * g) } else { (g, g) };
            let h0 = rng.range(0.0, HOP as f64 * 1e-6);
            let mut on = vec![0.0f64; n_hops];
            let mut low = vec![0.0f64; n_hops];
            for &(t, b, l) in &events {
                splat(&mut on, &mut low, h0, t + delay, b * gb, l * gl);
            }
            for &(ti, t, a) in &syll {
                let tk = &room.talkers[ti];
                let dt = dist(m.pos, tk.pos).max(0.3);
                let ga = 1.0 / dt;
                splat(&mut on, &mut low, h0, t + dt / 343.0, a * ga, 0.15 * a * ga);
            }
            // Crowd onsets: independent per mic.
            let mut t = rng.exp(1.0 / m.crowd_rate.max(1e-6));
            while t < song.dur_s && m.crowd_rate > 0.0 {
                let a = rng.exp(m.crowd_amp);
                splat(&mut on, &mut low, h0, t, 0.85 * a, 0.15 * a);
                t += rng.exp(1.0 / m.crowd_rate);
            }
            let res = rng.range(-room.residual_us, room.residual_us);
            let hops = (0..n_hops)
                .map(|n| {
                    let o = on[n] + (m.noise * rng.gauss()).abs();
                    let l = low[n] + (0.3 * m.noise * rng.gauss()).abs();
                    let t = ((h0 + n as f64 * HOP as f64 * 1e-6) * 1e6 + res) as i64;
                    (t, o as f32, l as f32, 0.3f32)
                })
                .collect();
            Stream { hops, delay_us: delay * 1e6 }
        })
        .collect()
}

/// One-to-one matches within ±tol; returns (F, P, R).
pub fn f_measure(est: &[f64], truth: &[f64], tol: f64) -> (f64, f64, f64) {
    if est.is_empty() || truth.is_empty() {
        return (0.0, 0.0, 0.0);
    }
    let mut used = vec![false; est.len()];
    let mut hit = 0usize;
    let mut j0 = 0usize;
    for &t in truth {
        while j0 < est.len() && est[j0] < t - tol {
            j0 += 1;
        }
        let mut best: Option<(usize, f64)> = None;
        let mut j = j0;
        while j < est.len() && est[j] <= t + tol {
            let d = (est[j] - t).abs();
            if !used[j] && best.is_none_or(|(_, bd)| d < bd) {
                best = Some((j, d));
            }
            j += 1;
        }
        if let Some((j, _)) = best {
            used[j] = true;
            hit += 1;
        }
    }
    let p = hit as f64 / est.len() as f64;
    let r = hit as f64 / truth.len() as f64;
    let f = if p + r > 0.0 { 2.0 * p * r / (p + r) } else { 0.0 };
    (f, p, r)
}

/// The network's schedule of events.
#[derive(Clone, Default)]
pub struct Net {
    /// (from s, to s, group of each node): packets only flow within a group.
    pub partition: Option<(f64, f64, Vec<u8>)>,
    /// (node index, time s): it dies (stops hearing, sending, rendering).
    pub death: Option<(usize, f64)>,
    /// (node index, time s): it is switched on only then (joins mid-song).
    pub join: Option<(usize, f64)>,
    /// (node index, time s, error µs): its mesh clock is off by `error` until then, when
    /// mesh time steps it right (mesh.md §6.2 steps corrections over 50 ms).
    pub clock_step: Option<(usize, f64, i64)>,
}

/// What one run records per node.
#[derive(Default, Clone)]
pub struct Trace {
    /// (true time s, counter) at each counter change.
    pub beats: Vec<(f64, u32)>,
    /// (true time s, bpm) every 100 ms.
    pub bpm: Vec<(f64, f32)>,
}

pub struct RunCfg<'a> {
    pub streams: &'a [Stream],
    pub room: &'a Room,
    pub mesh: bool,
    pub net: Net,
    pub dur_s: f64,
    pub seed: u64,
    /// Debug: print node 0's estimates against these true beats (s) once a second.
    pub trace: Option<(&'a Song, f64)>,
}

/// Offset (ms, in -P/2..P/2) of a beat time `b_us` from the nearest true beat.
pub fn beat_err_ms(song: &Song, ref_delay_s: f64, b_us: i64) -> f64 {
    let b = b_us as f64 * 1e-6;
    let beats = song.beats();
    let mut best = f64::MAX;
    for x in beats {
        let d = b - (x + ref_delay_s);
        if d.abs() < best.abs() {
            best = d;
        }
    }
    best * 1e3
}

/// Run every node, meshed or each alone; returns each node's trace and the nodes.
pub fn run(cfg: &RunCfg) -> (Vec<Trace>, Vec<Box<SimNode>>) {
    let n = cfg.streams.len();
    let mut rng = Rng::new(cfg.seed ^ 0xBEA7);
    let mut nodes: Vec<Box<SimNode>> = (0..n).map(|i| Box::new(SimNode::new(i as u16 + 1))).collect();
    let mut mesh_err: Vec<i64> = (0..n).map(|_| rng.range(-cfg.room.mesh_err_us, cfg.room.mesh_err_us) as i64).collect();
    let mut stepped = false;
    if let Some((k, _, e)) = cfg.net.clock_step {
        mesh_err[k] += e;
    }
    let mut traces = vec![Trace::default(); n];
    let mut next_hop = vec![0usize; n];
    let mut last_count: Vec<Option<u32>> = vec![None; n];
    // In flight: (deliver at µs, to, from, bytes).
    let mut air: Vec<(i64, usize, usize, Vec<u8>)> = Vec::new();
    let end = (cfg.dur_s * 1e6) as i64;
    let alive = |i: usize, t: i64| {
        cfg.net.death.is_none_or(|(k, at)| k != i || (t as f64) < at * 1e6)
            && cfg.net.join.is_none_or(|(k, at)| k != i || (t as f64) >= at * 1e6)
    };
    let linked = |a: usize, b: usize, t: i64| match &cfg.net.partition {
        Some((s, e, g)) if (t as f64) >= s * 1e6 && (t as f64) < e * 1e6 => g[a] == g[b],
        _ => true,
    };
    for node in nodes.iter_mut() {
        node.set_mesh(cfg.mesh);
    }
    let mut buf = [0u8; splanc_beat::wire::MAX_BODY];
    let mut t: i64 = 0;
    while t < end {
        if let Some((k, at, e)) = cfg.net.clock_step {
            if !stepped && t as f64 >= at * 1e6 {
                stepped = true;
                mesh_err[k] -= e;
                nodes[k].clock_step(-e);
            }
        }
        // Audio: each hop becomes available 25 ms after its capture.
        for i in 0..n {
            if !alive(i, t) {
                continue;
            }
            let hops = &cfg.streams[i].hops;
            while next_hop[i] < hops.len() && hops[next_hop[i]].0 + 25_000 <= t {
                let (ts, o, l, lv) = hops[next_hop[i]];
                // Stamped on this node's mesh clock.
                nodes[i].feed(ts + mesh_err[i], o, l, lv);
                next_hop[i] += 1;
            }
        }
        // The air.
        let mut k = 0;
        while k < air.len() {
            if air[k].0 <= t {
                let (_, to, from, bytes) = air.swap_remove(k);
                if alive(to, t) && linked(from, to, t) {
                    nodes[to].rx(t + mesh_err[to], from as u16 + 1, &bytes);
                }
            } else {
                k += 1;
            }
        }
        // Timers every 10 ms, and the transmit queue.
        if t % 10_000 == 0 {
            for i in 0..n {
                if !alive(i, t) {
                    continue;
                }
                nodes[i].tick(t + mesh_err[i]);
                while let Some(len) = nodes[i].pop_tx(&mut buf) {
                    for j in 0..n {
                        if j != i && rng.f() >= cfg.room.loss && linked(i, j, t) {
                            let d = rng.range(3_000.0, 30_000.0) as i64;
                            air.push((t + d, j, i, buf[..len].to_vec()));
                        }
                    }
                }
            }
        }
        if let (Some((song, rd)), true) = (cfg.trace, t % 1_000_000 == 0) {
            let f = nodes[0].pool.estimate();
            let l = None;
            let fmt = |e: Option<splanc_beat::Estimate>| match e {
                Some(e) => format!("{:6.1} bpm c{:.2} err {:7.1} ms", e.bpm(), e.conf, beat_err_ms(song, rd, e.beat_us)),
                None => "-".into(),
            };
            let shifts: Vec<String> = nodes[0].pool.active().map(|c| format!("{}:{:+.2}/{:.2}", c.node, c.shift, c.weight)).collect();
            let r = nodes[0].out(t).map(|o| {
                let last = t - (o.phase as f64 * 60e6 / o.bpm as f64) as i64;
                format!("{:6.1} bpm c{:.2} err {:7.1} ms #{}", o.bpm, o.conf, beat_err_ms(song, rd, last), o.count)
            });
            println!("t {:5.1} fused {} | local {} | rend {:?} | {:?}", t as f64 * 1e-6, fmt(f), fmt(l), r, shifts);
        }
        if let Ok(w) = std::env::var("BEAT_SIM_WINDOW") {
            let mut it = w.split(',').map(|x| x.parse::<f64>().unwrap());
            let (a, b) = (it.next().unwrap(), it.next().unwrap());
            let ts = t as f64 * 1e-6;
            if ts >= a && ts < b && t % 250_000 == 0 {
                for (i, nd) in nodes.iter().enumerate() {
                    let (solo, pr, coh, osc, ev) = nd.debug();
                    println!(
                        "w {ts:5.2} n{} rend {:?} solo {solo} pref {:.0} coh {coh:.2} osc {:?} ev {:?} peers {}",
                        i + 1,
                        nd.out(t + mesh_err[i]).map(|o| o.raw as f64 / 65536.0),
                        pr,
                        osc.map(|o| (o.period_us, o.phase_at(t) as f64 / 65536.0, o.conf)),
                        ev.map(|e| (e.period_us as i64, e.conf)),
                        nd.peers(t)
                    );
                }
            }
        }
        // Render: every node's counter at 1 ms resolution, on its own mesh clock.
        for i in 0..n {
            if !alive(i, t) {
                continue;
            }
            if let Some(o) = nodes[i].out(t + mesh_err[i]) {
                if last_count[i] != Some(o.count) {
                    if last_count[i].is_some() {
                        traces[i].beats.push((t as f64 * 1e-6, o.count));
                    }
                    last_count[i] = Some(o.count);
                }
                if t % 100_000 == 0 {
                    traces[i].bpm.push((t as f64 * 1e-6, o.bpm));
                }
            }
        }
        t += 1_000;
    }
    (traces, nodes)
}

pub struct Score {
    pub f: f64,
    /// Fraction of 100 ms samples with the tempo within 4 % (Acc1).
    pub tempo: f64,
}

pub fn score(tr: &Trace, song: &Song, ref_delay_s: f64, from_s: f64, to_s: f64) -> Score {
    let truth: Vec<f64> = song.beats().iter().map(|b| b + ref_delay_s).filter(|&b| b >= from_s && b < to_s).collect();
    let est: Vec<f64> = tr.beats.iter().map(|b| b.0).filter(|&b| b >= from_s && b < to_s).collect();
    let (f, _, _) = f_measure(&est, &truth, 0.070);
    let samples: Vec<&(f64, f32)> = tr.bpm.iter().filter(|b| b.0 >= from_s && b.0 < to_s).collect();
    let ok = samples
        .iter()
        .filter(|(t, bpm)| {
            let truth = song.bpm_at(*t);
            ((*bpm as f64) / truth - 1.0).abs() < 0.04
        })
        .count();
    let tempo = if samples.is_empty() { 0.0 } else { ok as f64 / samples.len() as f64 };
    Score { f, tempo }
}

/// Cross-node agreement: for every beat counter value every listed node rendered in
/// [from, to), the spread (max − min, ms) of the instants they rendered it.
pub fn spreads(traces: &[&Trace], from_s: f64, to_s: f64) -> Vec<f64> {
    use std::collections::HashMap;
    let mut by: HashMap<u32, Vec<f64>> = HashMap::new();
    for tr in traces {
        for &(t, c) in &tr.beats {
            if t >= from_s && t < to_s {
                by.entry(c).or_default().push(t);
            }
        }
    }
    let mut v: Vec<f64> = by
        .values()
        .filter(|ts| ts.len() == traces.len())
        .map(|ts| {
            let mx = ts.iter().cloned().fold(f64::MIN, f64::max);
            let mn = ts.iter().cloned().fold(f64::MAX, f64::min);
            (mx - mn) * 1e3
        })
        .collect();
    v.sort_by(|a, b| a.partial_cmp(b).unwrap());
    v
}

pub fn pct(v: &[f64], p: f64) -> f64 {
    if v.is_empty() {
        return f64::NAN;
    }
    v[((v.len() - 1) as f64 * p).round() as usize]
}

/// (time of the earliest flash s, spread ms) for every counter value all `traces` rendered.
pub fn spread_series(traces: &[&Trace], from_s: f64, to_s: f64) -> Vec<(f64, f64)> {
    use std::collections::HashMap;
    let mut by: HashMap<u32, Vec<f64>> = HashMap::new();
    for tr in traces {
        for &(t, c) in &tr.beats {
            if t >= from_s && t < to_s {
                by.entry(c).or_default().push(t);
            }
        }
    }
    let mut v: Vec<(f64, f64)> = by
        .values()
        .filter(|ts| ts.len() == traces.len())
        .map(|ts| {
            let mx = ts.iter().cloned().fold(f64::MIN, f64::max);
            let mn = ts.iter().cloned().fold(f64::MAX, f64::min);
            (mn, (mx - mn) * 1e3)
        })
        .collect();
    v.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap());
    v
}

/// Seconds from `event_s` until the `traces` agree (every shared beat within `tol_ms` for
/// the following `hold_s`); None if they never do before `to_s`.
pub fn convergence(traces: &[&Trace], event_s: f64, to_s: f64, tol_ms: f64, hold_s: f64) -> Option<f64> {
    let s = spread_series(traces, event_s, to_s);
    for (i, &(t, _)) in s.iter().enumerate() {
        if t + hold_s > to_s {
            break;
        }
        if s[i..].iter().take_while(|x| x.0 < t + hold_s).all(|x| x.1 < tol_ms) {
            return Some(t - event_s);
        }
    }
    None
}
