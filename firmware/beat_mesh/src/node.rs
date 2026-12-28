//! One fixture's beat: leaderless, the same code on every node and for a node alone.
//!
//! **Evidence, shared symmetrically.** Every node with a microphone broadcasts its onset
//! stream (wire::Onsets, 4 Hz). Every node pools its own stream with up to `S − 1`
//! neighbours' (crate::pool: lag-aligned, SNR-weighted, aged out after 2 s) and runs the
//! tracker on the pooled envelope. No node is special; a node alone pools one stream.
//!
//! **Agreement on the output, by gossip.** Every node runs its own beat oscillator (a
//! crate::conductor clock: continuous phase, PI-steered tempo) and broadcasts it with its
//! evidence (wire::Model, 4 Hz). Each segment, a node steers its oscillator toward the
//! confidence-weighted consensus of
//! - its own evidence (its pooled tracker),
//! - its neighbours' evidence, and
//! - its neighbours' oscillators (Kuramoto / firefly coupling: this is what makes the
//!   rendered clocks converge to one, not just to similar ones),
//!
//! each aged linearly to nothing over 2 s. Tempo: the weighted mean of the periods after
//! **octave folding** (a period half or double the reference counts as the reference), so a
//! neighbour locked an octave off votes for the beat grid instead of fighting it, and the
//! octave itself is a vote (the reference switches when the other octave outweighs it 1.5:1
//! for a second).
//! Phase: the circular mean at the segment's start. Neighbours whose tempo is not within
//! 5 % of the reference after folding are ignored: fixtures hearing different music form
//! separate groups instead of averaging two songs.
//!
//! **The counter** agrees by max-consensus: if a coupled neighbour's oscillator is whole
//! beats ahead of this node's (in phase within 0.2 beat), this node's counter jumps forward
//! to it; it never goes back. A node that joins with no clock of its own adopts its best
//! neighbour's outright, so a join is seamless for the group and immediate for the joiner.
//!
//! **No jumps.** Everything reaches the rendered clock through the conductor's PI loop and
//! the renderer's blend (phase only; counter jumps are not eased): joins, leaves, partitions,
//! merges and mesh clock steps ([`Node::clock_step`]) all bend the clock, never break it.

use crate::conductor::{Conductor, Seg, FRAC, LEAD_US, STEER_CONF};
use crate::fmath::{abs, atan2_turns, clamp, clamp01, cos_turns, floor, sin_turns, sqrt};
use crate::oss::OssNorm;
use crate::pool::Pool;
use crate::render::{BeatOut, Renderer};
use crate::tracker::{Estimate, Scratch, Tracker};
use crate::wire::{put_record, records, Model, Onsets, MAX_BODY, MAX_HOPS, MAX_MSG, T_MODEL, T_ONSETS};
use crate::HOP_US;

/// Hops one `Onsets` holds at most; normally a batch is the ~25 hops between two segments
/// (250 ms), sent with the model in one body.
pub const BATCH: usize = MAX_HOPS;
/// Neighbours whose `Model` this node keeps.
pub const PEERS: usize = 8;
/// A neighbour's `Model` counts for this long, linearly less as it ages.
pub const PEER_FRESH_US: i64 = 2_000_000;
/// The node has a microphone while a hop was fed this recently.
pub const MIC_FRESH_US: i64 = 1_000_000;
/// Below this loudness (the contract's 0..1 `level`, smoothed) a node sends no stream.
pub const LEVEL_GATE: f32 = 0.01;
/// Tempo compatibility after octave folding.
pub const TEMPO_TOL: f32 = 0.05;
/// The other octave must outweigh the reference by this much to win the vote.
pub const OCTAVE_SWITCH: f32 = 1.5;
/// ...for this many segments in a row.
pub const OCTAVE_HOLD: u8 = 4;
/// The coupling gain: the share of the neighbours' mean phase difference a node adds to its
/// tracking error. Two nodes whose evidence differs by e settle e / (1 + 2·K) apart.
pub const K_COUPLE: f32 = 2.0;
/// Own evidence this confident defines the node's group (which music it is hearing).
pub const OWN_GROUP_CONF: f32 = 0.7;
/// ...for this many segments in a row (5 s) before a node leaves (or rejoins) its group.
pub const SOLO_HOLD: u8 = 20;
/// ...and its stream correlates with the neighbours' less than this.
pub const SOLO_RHO: f32 = 0.15;
/// An oscillator-only consensus (nobody has evidence) loses this share of confidence per
/// segment, so freewheeling nodes cannot keep each other confident forever.
const OSC_ONLY_DECAY: f32 = 0.92;
const OUTBOX: usize = 4;
const SRC: u32 = 1;
const MAX_SRC: usize = 1 + 2 * PEERS;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Stats {
    pub tx_onsets: u32,
    pub tx_models: u32,
    pub rx_models: u32,
    pub rx_onsets: u32,
    pub tx_dropped: u32,
    pub counter_jumps: u32,
    pub adoptions: u32,
    pub octave_switches: u32,
    pub clock_steps: u32,
}

/// One neighbour as this node sees it ([`Node::debug_view`]).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct PeerView {
    pub node: u16,
    /// Since its last `Model`.
    pub age_ms: u32,
    /// Its oscillator (the beat it renders) and that estimate's confidence (0..1).
    pub osc_bpm: f32,
    pub osc_conf: f32,
    /// Its evidence (what its pool or own tracker hears); conf 0 = none.
    pub ev_bpm: f32,
    pub ev_conf: f32,
    /// Its beat phase now minus ours, beats, -0.5..0.5 (NaN without both oscillators):
    /// 0 when the two fixtures flash together.
    pub phase_diff: f32,
    /// Its beat counter minus ours (whole beats).
    pub count_diff: i32,
}

/// A node's state for the beat-mesh debugger ([`Node::debug_view`]). `Copy`, fixed size.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct DebugView {
    /// Mesh µs it describes.
    pub t: i64,
    pub me: u16,
    pub mesh: bool,
    pub solo: bool,
    pub mic: bool,
    pub live_peers: u8,
    pub consensus_bpm: f32,
    pub coherence: f32,
    /// This microphone's own tracker (tempo / phase clarity: tc, pc).
    pub own_bpm: f32,
    pub own_conf: f32,
    pub own_tc: f32,
    pub own_pc: f32,
    /// The pooled tracker (own + neighbours' onset streams).
    pub pool_bpm: f32,
    pub pool_conf: f32,
    pub pool_streams: u8,
    /// What steers the oscillator (pool, or own when solo).
    pub ev_bpm: f32,
    pub ev_conf: f32,
    pub osc_bpm: f32,
    pub osc_conf: f32,
    /// What the effects get (audio_bpm, audio_beat_phase, audio_beat, audio_beat_conf).
    pub out_bpm: f32,
    pub out_phase: f32,
    pub out_count: u32,
    pub out_conf: f32,
    pub stats: Stats,
    pub peers: [PeerView; PEERS],
    pub n_peers: u8,
}

/// A neighbour's latest `Model`. Zeroed = empty.
#[derive(Clone, Copy, Debug, Default)]
struct Peer {
    node: u16,
    live: bool,
    seq: u16,
    last: i64,
    osc: Seg,
    ev_beat: i64,
    ev_period: u32,
    ev_conf: u8,
}

/// One input to the consensus: a beat grid (a period and an instant on the grid) and a
/// weight. `osc`: a neighbour's oscillator (its counter takes part in the max-consensus).
#[derive(Clone, Copy, Default)]
struct Src {
    period: f32,
    beat: i64,
    w: f32,
    ev: bool,
    osc: Seg,
}

/// The consensus a segment steers toward.
struct Target {
    est: Option<Estimate>,
    /// Beats to move the counter forward (max-consensus).
    jump: i64,
    /// No clock yet: start from this neighbour's.
    adopt: Option<Seg>,
}

/// Zeroed (plus the id) is a valid, empty node. `S`: streams pooled (own + neighbours).
pub struct Node<const S: usize> {
    me: u16,
    mesh: bool,
    oss: OssNorm,
    pub pool: Pool<S>,
    /// This microphone alone: the anchor that tells "my room's music" from the neighbours'
    /// when they disagree (a fixture hearing other music; see `solo`).
    pub own: Tracker,
    /// The node hears other music than its neighbours: its own tracker is its evidence and
    /// its group is whoever is compatible with it.
    solo: bool,
    solo_n: u8,
    osc: Conductor,
    render: Renderer,
    peers: [Peer; PEERS],
    fed: bool,
    last_feed: i64,
    level: f32,
    batch: [u8; BATCH],
    batch_n: u8,
    batch_seq: u8,
    batch_t0: i64,
    batch_last: i64,
    mseq: u16,
    /// The body being built (sent at the next segment), and the queue of finished ones.
    pend: [u8; MAX_BODY],
    pend_len: u8,
    out: [[u8; MAX_BODY]; OUTBOX],
    out_len: [u8; OUTBOX],
    out_head: u8,
    out_n: u8,
    /// The consensus tempo (µs per beat; 0 = none): the reference for octave folding and
    /// compatibility. Not the oscillator's own period, which carries the loop's corrections.
    p_ref: f32,
    /// Segments in a row where most of the input weight was incompatible with `p_ref`.
    outvoted: u8,
    octave_n: u8,
    /// The coherence of the last consensus (0..1, diagnostics).
    pub coherence: f32,
    pub stats: Stats,
    pub scratch: Scratch,
}

impl<const S: usize> Node<S> {
    pub fn new(me: u16) -> Node<S> {
        // SAFETY: every field is an integer, float, bool or array/struct of them.
        let mut n: Node<S> = unsafe { core::mem::zeroed() };
        n.me = me;
        n
    }

    /// Initialize a node in place (firmware: a heap block, no stack temporary).
    ///
    /// # Safety
    /// `p` is valid for writes of a `Node<S>`.
    pub unsafe fn init_in_place(p: *mut Node<S>, me: u16) {
        core::ptr::write_bytes(p, 0, 1);
        (*p).me = me;
    }

    pub fn me(&self) -> u16 {
        self.me
    }

    /// lab/mini-field: the octave vote (segments in a row for the other octave, segments
    /// most of the weight was incompatible).
    pub fn votes(&self) -> (u8, u8) {
        (self.octave_n, self.outvoted)
    }

    /// The mesh's node id (it can change when the node (re)joins a mesh).
    pub fn set_id(&mut self, me: u16) {
        self.me = me;
    }

    /// Member of a mesh with mesh time, or not. Off: neighbours are forgotten (the node is
    /// then simply a node alone; nothing else changes).
    pub fn set_mesh(&mut self, on: bool) {
        if !on && self.mesh {
            self.peers = [Peer::default(); PEERS];
        }
        self.mesh = on;
    }

    pub fn has_mic(&self, now: i64) -> bool {
        self.fed && now - self.last_feed <= MIC_FRESH_US
    }

    pub fn renderer(&self) -> &Renderer {
        &self.render
    }

    pub fn out(&self, t: i64) -> Option<BeatOut> {
        self.render.out(t)
    }

    /// Live neighbours (diagnostics).
    pub fn peers(&self, now: i64) -> usize {
        self.peers.iter().filter(|p| p.live && now - p.last <= PEER_FRESH_US).count()
    }

    /// Diagnostics: (solo, consensus period µs, coherence, oscillator, evidence).
    pub fn debug(&self) -> (bool, f32, f32, Option<Seg>, Option<Estimate>) {
        (self.solo, self.p_ref, self.coherence, self.osc.last(), self.evidence())
    }

    /// Everything the beat-mesh debugger records about this node at mesh time `now`
    /// (field capture: the app's record button, `beat_debug` pushes).
    pub fn debug_view(&self, now: i64) -> DebugView {
        let bpm = |p: f32| if p > 0.0 { 60e6 / p } else { 0.0 };
        let own = if S > 1 { self.own.estimate() } else { None };
        let pool = if S > 0 { self.pool.estimate() } else { None };
        let ev = self.evidence();
        let osc = self.osc.last();
        let mine = osc.map(|o| o.phase_at(now));
        let mut peers = [PeerView::default(); PEERS];
        let mut n = 0;
        for p in self.peers.iter().filter(|p| p.live) {
            // The neighbour's beat phase now minus ours, in beats, wrapped to -0.5..0.5.
            let diff = match (mine, p.osc.period_us) {
                (Some(m), per) if per > 0 => {
                    let d = (p.osc.phase_at(now) - m).rem_euclid(FRAC) as f32 / FRAC as f32;
                    if d >= 0.5 { d - 1.0 } else { d }
                }
                _ => f32::NAN,
            };
            peers[n] = PeerView {
                node: p.node,
                age_ms: ((now - p.last).max(0) / 1000).min(u32::MAX as i64) as u32,
                osc_bpm: bpm(p.osc.period_us as f32),
                osc_conf: p.osc.conf as f32 / 255.0,
                ev_bpm: bpm(p.ev_period as f32),
                ev_conf: p.ev_conf as f32 / 255.0,
                phase_diff: diff,
                count_diff: match mine {
                    Some(m) if p.osc.period_us > 0 => (p.osc.phase_at(now) - m + FRAC / 2).div_euclid(FRAC) as i32,
                    _ => 0,
                },
            };
            n += 1;
        }
        let out = self.render.out(now);
        DebugView {
            t: now,
            me: self.me,
            mesh: self.mesh,
            solo: self.solo,
            mic: self.has_mic(now),
            live_peers: self.peers(now) as u8,
            consensus_bpm: bpm(self.p_ref),
            coherence: self.coherence,
            own_bpm: own.map_or(0.0, |e| bpm(e.period_us)),
            own_conf: own.map_or(0.0, |e| e.conf),
            own_tc: if S > 1 { self.own.tc } else { 0.0 },
            own_pc: if S > 1 { self.own.pc } else { 0.0 },
            pool_bpm: pool.map_or(0.0, |e| bpm(e.period_us)),
            pool_conf: pool.map_or(0.0, |e| e.conf),
            pool_streams: if S > 0 { self.pool.n_active() as u8 } else { 0 },
            ev_bpm: ev.map_or(0.0, |e| bpm(e.period_us)),
            ev_conf: ev.map_or(0.0, |e| e.conf),
            osc_bpm: osc.map_or(0.0, |o| bpm(o.period_us as f32)),
            osc_conf: osc.map_or(0.0, |o| o.conf as f32 / 255.0),
            out_bpm: out.map_or(0.0, |o| o.bpm),
            out_phase: out.map_or(0.0, |o| o.phase),
            out_count: out.map_or(0, |o| o.count),
            out_conf: out.map_or(0.0, |o| o.conf),
            stats: self.stats,
            peers,
            n_peers: n as u8,
        }
    }

    /// This node's mesh clock stepped by `delta_us` (new mesh time = old + delta; the glue
    /// sees the mesh-minus-local offset jump). The beat clock is re-anchored so it runs on
    /// unbroken in local time; the coupling then eases it back onto the group's beat in the
    /// (corrected) mesh time. Mesh time only steps for corrections over 50 ms (mesh.md §6.2).
    pub fn clock_step(&mut self, delta_us: i64) {
        self.osc.clock_step(delta_us);
        self.render.clock_step(delta_us);
        if S > 0 {
            self.pool.clock_step(delta_us);
            self.own.clock_step(delta_us);
        }
        self.last_feed += delta_us;
        for p in self.peers.iter_mut() {
            p.last += delta_us;
        }
        // The batch in progress was stamped on the old clock: re-expressed like the rest.
        self.batch_t0 += delta_us;
        self.batch_last += delta_us;
        self.stats.clock_steps += 1;
    }

    /// Add a message to the body being built; a full body is queued first.
    fn add(&mut self, msg: &[u8]) {
        let mut len = self.pend_len as usize;
        if !put_record(&mut self.pend, &mut len, msg) {
            self.send_pending();
            len = 0;
            if !put_record(&mut self.pend, &mut len, msg) {
                return;
            }
        }
        self.pend_len = len as u8;
    }

    fn send_pending(&mut self) {
        let n = self.pend_len as usize;
        if n > 0 {
            let b = self.pend;
            self.queue(&b[..n]);
            self.pend_len = 0;
        }
    }

    fn queue(&mut self, msg: &[u8]) {
        if self.out_n as usize == OUTBOX {
            self.out_head = ((self.out_head as usize + 1) % OUTBOX) as u8;
            self.out_n -= 1;
            self.stats.tx_dropped += 1;
        }
        let i = (self.out_head as usize + self.out_n as usize) % OUTBOX;
        self.out[i][..msg.len()].copy_from_slice(msg);
        self.out_len[i] = msg.len() as u8;
        self.out_n += 1;
    }

    /// The next body to broadcast one hop on the `BEAT` port.
    pub fn pop_tx(&mut self, out: &mut [u8]) -> Option<usize> {
        if self.out_n == 0 {
            return None;
        }
        let i = self.out_head as usize;
        let n = self.out_len[i] as usize;
        out.get_mut(..n)?.copy_from_slice(&self.out[i][..n]);
        self.out_head = ((i + 1) % OUTBOX) as u8;
        self.out_n -= 1;
        Some(n)
    }

    fn quality(&self) -> u8 {
        let loud = if self.level >= 0.1 { 1.0 } else { self.level / 0.1 };
        let own = self.pool.c.iter().find(|c| c.own && c.active).map_or(0.5, |c| if c.measured { clamp01(c.rho) } else { 0.5 });
        (own * loud * 255.0) as u8
    }

    /// One 10 ms hop from this node's microphone (the audio contract's `feed_onset`).
    pub fn feed(&mut self, t: i64, onset: f32, low_flux: f32, level: f32) {
        if S == 0 {
            // A follower (no microphone, no pool): nothing to hear.
            return;
        }
        self.fed = true;
        self.last_feed = t;
        let v = self.oss.push(onset, low_flux);
        if S > 1 {
            // With one stream the pool's tracker is this microphone's: no second tracker.
            self.own.push(t, v, &mut self.scratch);
        }
        let lv = if level > 0.0 { level } else { 0.0 };
        self.level += 0.01 * (lv - self.level);
        if self.batch_n > 0 && abs((t - self.batch_last - HOP_US) as f32) > (HOP_US / 2) as f32 {
            self.flush(t);
        }
        if self.batch_n == 0 {
            self.batch_t0 = t;
        }
        self.batch[self.batch_n as usize] = v;
        self.batch_n += 1;
        self.batch_last = t;
        if self.batch_n as usize == BATCH {
            self.flush(t);
        }
    }

    fn flush(&mut self, now: i64) {
        if S == 0 {
            return;
        }
        let n = self.batch_n as usize;
        self.batch_n = 0;
        if n == 0 {
            return;
        }
        self.batch_seq = self.batch_seq.wrapping_add(1);
        let lv = (self.level * 255.0).min(255.0) as u8;
        let o = Onsets { seq: self.batch_seq, quality: self.quality(), level: lv, t0_us: self.batch_t0, hops: &self.batch[..n] };
        let mut b = [0u8; MAX_MSG];
        let Some(len) = o.encode(&mut b) else { return };
        // The own stream always goes into the own pool (a node alone pools just this).
        let me = self.me;
        self.pool.on_onsets(now, me, true, &o);
        if self.mesh && self.level >= LEVEL_GATE {
            self.add(&b[..len]);
            self.stats.tx_onsets += 1;
        }
    }

    /// A `BEAT` port packet from `origin`.
    pub fn rx(&mut self, now: i64, origin: u16, body: &[u8]) {
        if origin == self.me || !self.mesh {
            return;
        }
        for msg in records(body) {
            match msg.first() {
                // A follower (S = 0) pools nothing: it follows the neighbours' models.
                Some(&T_ONSETS) if S > 0 => {
                    if let Some(o) = Onsets::decode(msg) {
                        self.stats.rx_onsets += 1;
                        self.pool.on_onsets(now, origin, false, &o);
                    }
                }
                Some(&T_MODEL) => {
                    if let Some(m) = Model::decode(msg) {
                        self.stats.rx_models += 1;
                        self.on_model(now, origin, &m);
                    }
                }
                _ => {}
            }
        }
    }

    fn on_model(&mut self, now: i64, origin: u16, m: &Model) {
        let i = match self.peers.iter().position(|p| p.live && p.node == origin) {
            Some(i) => {
                if (m.seq.wrapping_sub(self.peers[i].seq) as i16) <= 0 {
                    return;
                }
                i
            }
            None => {
                // A free slot, else the stalest.
                let mut best = 0;
                for (i, p) in self.peers.iter().enumerate() {
                    if !p.live {
                        best = i;
                        break;
                    }
                    if p.last < self.peers[best].last {
                        best = i;
                    }
                }
                best
            }
        };
        self.peers[i] = Peer {
            node: origin,
            live: true,
            seq: m.seq,
            last: now,
            osc: Seg { at: m.at_us, phase: m.beat as i64 * FRAC + m.frac as i64, period_us: m.period_us, conf: m.conf },
            ev_beat: m.ev_beat_us,
            ev_period: m.ev_period_us,
            ev_conf: m.ev_conf,
        };
    }

    /// Timers: the pool, and (every 250 ms) the coupled oscillator and its gossip.
    pub fn tick(&mut self, now: i64) {
        if S > 0 {
            self.pool.tick(now, &mut self.scratch);
        }
        for p in self.peers.iter_mut() {
            if p.live && now - p.last > PEER_FRESH_US {
                p.live = false;
            }
        }
        if !self.osc.due(now) {
            return;
        }
        // The onsets since the last segment go out with this segment's model, one body.
        self.flush(now);
        self.check_solo();
        let tg = self.consensus(now, now + LEAD_US);
        if self.osc.last().is_none() {
            if let Some(a) = tg.adopt {
                self.osc.seed(a);
                self.stats.adoptions += 1;
            }
        } else if tg.jump > 0 {
            self.osc.advance_beats(tg.jump);
            self.stats.counter_jumps += 1;
        }
        let Some(seg) = self.osc.step(now, tg.est) else {
            self.send_pending();
            return;
        };
        self.mseq = self.mseq.wrapping_add(1);
        self.render.push(now, seg, SRC, self.mseq);
        if self.mesh {
            let ev = self.evidence();
            let m = Model {
                flags: 0,
                seq: self.mseq,
                at_us: seg.at,
                beat: seg.phase.div_euclid(FRAC) as u32,
                frac: seg.phase.rem_euclid(FRAC) as u16,
                period_us: seg.period_us,
                conf: seg.conf,
                ev_beat_us: ev.map_or(0, |e| e.beat_us),
                ev_period_us: ev.map_or(0, |e| e.period_us as u32),
                ev_conf: ev.map_or(0, |e| (e.conf * 255.0) as u8),
                streams: if S > 0 { self.pool.n_active() as u8 } else { 0 },
            };
            let mut b = [0u8; MAX_MSG];
            if let Some(len) = m.encode(&mut b) {
                self.add(&b[..len]);
                self.stats.tx_models += 1;
            }
        }
        self.send_pending();
    }

    /// This node's evidence: its pool's, or its own microphone's alone while `solo`.
    fn evidence(&self) -> Option<Estimate> {
        if S == 0 {
            return None;
        }
        let e = if self.solo { self.own.estimate() } else { self.pool.estimate() };
        e.filter(|e| e.conf >= STEER_CONF)
    }

    /// Solo when this microphone confidently hears a tempo incompatible with the pool's
    /// for 5 s; back when it hears the pool's tempo again for 5 s.
    fn check_solo(&mut self) {
        if S <= 1 {
            return;
        }
        let (Some(o), Some(p)) = (self.own.estimate(), self.pool.estimate()) else {
            self.solo_n = 0;
            return;
        };
        // Hearing other music, not just a noisy mic: this stream is confident on its own,
        // disagrees with the pool's tempo, and barely correlates with the neighbours'.
        let apart = self.pool.c.iter().find(|c| c.own && c.active).is_some_and(|c| c.measured && c.rho < SOLO_RHO);
        let differ = o.conf >= OWN_GROUP_CONF && apart && fold(p.period_us, o.period_us).is_none();
        // Back with the group only when this microphone hears the group's tempo again (not
        // merely when it loses confidence in its own: a break in the other room's music).
        let agree = o.conf >= STEER_CONF && fold(p.period_us, o.period_us).is_some();
        let flip = if self.solo { agree } else { differ };
        if flip {
            self.solo_n = self.solo_n.saturating_add(1);
            if self.solo_n >= SOLO_HOLD {
                self.solo = !self.solo;
                self.solo_n = 0;
            }
        } else {
            self.solo_n = 0;
        }
    }

    /// The consensus at `t` (the next segment's start) of this node's evidence and its live
    /// neighbours' evidence and oscillators.
    fn consensus(&mut self, now: i64, t: i64) -> Target {
        let mut src = [Src::default(); MAX_SRC];
        let mut n = 0;
        let mut own_ev = false;
        if let Some(e) = self.evidence() {
            src[n] = Src { period: e.period_us, beat: e.beat_us, w: e.conf, ev: true, osc: Seg::default() };
            n += 1;
            own_ev = true;
        }
        for p in self.peers.iter().filter(|p| p.live) {
            let age = now - p.last;
            if age > PEER_FRESH_US {
                continue;
            }
            let a = 1.0 - age as f32 / PEER_FRESH_US as f32;
            if p.ev_conf > 0 && p.ev_period > 0 {
                src[n] = Src { period: p.ev_period as f32, beat: p.ev_beat, w: a * p.ev_conf as f32 / 255.0, ev: true, osc: Seg::default() };
                n += 1;
            }
            if p.osc.is_some() {
                // The instant on its grid nearest t: t minus its phase within the beat.
                let ph = p.osc.phase_at(t);
                let beat = t - (ph.rem_euclid(FRAC) * p.osc.period_us as i64) / FRAC;
                let w = a * (p.osc.conf as f32 / 255.0).max(0.02);
                src[n] = Src { period: p.osc.period_us as f32, beat, w, ev: false, osc: p.osc };
                n += 1;
            }
        }
        let src = &src[..n];
        let own = self.osc.last();
        let none = Target { est: None, jump: 0, adopt: None };
        if src.is_empty() {
            return none;
        }
        // Reference tempo: the last consensus, else the heaviest input; re-chosen when most
        // of the weight has been incompatible with it for a second (the music changed).
        let heaviest = src.iter().fold((0.0, 0.0f32), |b, s| if s.w > b.1 { (s.period, s.w) } else { b }).0;
        let mut p0 = if self.p_ref > 0.0 { self.p_ref } else { heaviest };
        // A node that hears other music than its neighbours (`solo`) follows its own
        // evidence: the neighbours (incompatible with it even after folding) are not its group.
        if let Some(e) = src.first().filter(|_| self.solo && own_ev) {
            if fold(e.period, p0).is_none() {
                p0 = e.period;
            }
        }
        // Octave vote: weights per fold class (period ×1/2, ×1, ×2 relative to the reference).
        let mut w = [0.0f32; 3];
        let total: f32 = src.iter().map(|s| s.w).sum();
        for s in src {
            if let Some(k) = fold(s.period, p0) {
                w[k] += s.w;
            }
        }
        let own_rules = self.solo && own_ev;
        if !own_rules && w[0] + w[1] + w[2] < 0.4 * total {
            self.outvoted = self.outvoted.saturating_add(1);
            if self.outvoted >= 4 {
                self.outvoted = 0;
                p0 = heaviest;
                w = [0.0; 3];
                for s in src {
                    if let Some(k) = fold(s.period, p0) {
                        w[k] += s.w;
                    }
                }
            }
        } else {
            self.outvoted = 0;
        }
        // The other octave must win the vote for a second in a row (an octave flip is the
        // most visible error a beat light can make; don't make it on one noisy estimate).
        let up = w[0] > OCTAVE_SWITCH * w[1] && w[0] >= w[2];
        let down = !up && w[2] > OCTAVE_SWITCH * w[1];
        if up || down {
            self.octave_n = self.octave_n.saturating_add(1);
            if self.octave_n >= OCTAVE_HOLD || own.is_none() {
                self.octave_n = 0;
                p0 *= if up { 0.5 } else { 2.0 };
                self.stats.octave_switches += own.is_some() as u32;
            }
        } else {
            self.octave_n = 0;
        }
        // Reference phase for the half-tempo ambiguity: this node's clock, else the first input.
        let ref_ph = match own {
            Some(o) => o.phase_at(t).rem_euclid(FRAC) as f32 / FRAC as f32,
            None => frac_of(t - src[0].beat, p0),
        };
        // Evidence and oscillators play different parts. The evidence's circular mean is
        // where the beat is: the oscillator tracks it with the loop's full gain. The
        // neighbours' oscillators enter as a coupling term, the mean of their phase
        // *differences* from this node's: zero once the group agrees, so it pulls the clocks
        // together without diluting the tracking (were they averaged in with the evidence,
        // every clock lagging a tempo ramp would hold every other one back).
        let (mut ew, mut ec, mut es, mut ep) = (0.0f32, 0.0f32, 0.0f32, 0.0f32);
        let (mut ow, mut oc, mut os, mut op) = (0.0f32, 0.0f32, 0.0f32, 0.0f32);
        let (mut ev_conf, mut osc_conf) = (0.0f32, 0.0f32);
        let mut jump = 0i64;
        let mut adopt: Option<(Seg, f32)> = None;
        for s in src {
            let Some(k) = fold(s.period, p0) else { continue };
            let p = s.period * [2.0, 1.0, 0.5][k];
            // Its phase at t, extrapolated at its own tempo, in this node's beats.
            let x = (t - s.beat) as f32 / s.period * [0.5f32, 1.0, 2.0][k];
            let mut ph = x - floor(x);
            if k == 0 {
                // A source at double tempo also beats on our off-beats: take its beat nearer ours.
                let alt = ph + 0.5 - floor(ph + 0.5);
                if circ_dist(alt, ref_ph) < circ_dist(ph, ref_ph) {
                    ph = alt;
                }
            }
            if s.ev {
                ew += s.w;
                ep += s.w * p;
                ec += s.w * cos_turns(ph);
                es += s.w * sin_turns(ph);
                ev_conf = ev_conf.max(s.w);
                continue;
            }
            // An oscillator: its phase relative to this node's (absolute, with no clock yet).
            let rel = if own.is_some() { ph - ref_ph } else { ph };
            ow += s.w;
            op += s.w * p;
            oc += s.w * cos_turns(rel);
            os += s.w * sin_turns(rel);
            osc_conf = osc_conf.max(s.osc.conf as f32 / 255.0);
            if k == 1 {
                // Max-consensus on the counter, between clocks in phase.
                if let Some(o) = own {
                    let d = s.osc.phase_at(t) - o.phase_at(t);
                    let whole = (d + FRAC / 2).div_euclid(FRAC);
                    if whole >= 1 && abs((d - whole * FRAC) as f32) < 0.2 * FRAC as f32 {
                        jump = jump.max(whole);
                    }
                } else if adopt.is_none_or(|(_, aw)| s.w > aw) {
                    adopt = Some((s.osc, s.w));
                }
            }
        }
        if ew <= 0.0 && ow <= 0.0 {
            return none;
        }
        let ev_coh = if ew > 0.0 { sqrt(ec * ec + es * es) / ew } else { 0.0 };
        let osc_coh = if ow > 0.0 { sqrt(oc * oc + os * os) / ow } else { 0.0 };
        self.coherence = if ew > 0.0 { ev_coh } else { osc_coh };
        let (ph, period, conf) = match (ew > 0.0, own.is_some()) {
            // Track the evidence, coupled to the neighbours' clocks.
            (true, true) => {
                let mut err = atan2_turns(es, ec) - ref_ph;
                err -= floor(err + 0.5);
                if ow > 0.0 {
                    // Half a beat off is ambiguous in sign: take the coupling's sign from the
                    // evidence so the two push together instead of cancelling (they would
                    // otherwise pin a node exactly on the off-beat), and keep the sum short
                    // of half a beat, where the conductor would wrap it.
                    let mut c = atan2_turns(os, oc);
                    if c - err > 0.5 {
                        c -= 1.0;
                    } else if err - c > 0.5 {
                        c += 1.0;
                    }
                    err = clamp(err + K_COUPLE * osc_coh * c, -0.45, 0.45);
                }
                (ref_ph + err, ep / ew, ev_conf * ev_coh)
            }
            // No clock yet: start on the evidence.
            (true, false) => (atan2_turns(es, ec), ep / ew, ev_conf * ev_coh),
            // Nobody hears the music: follow the neighbours' clocks.
            (false, true) => (ref_ph + atan2_turns(os, oc), op / ow, osc_conf * OSC_ONLY_DECAY),
            (false, false) => (atan2_turns(os, oc), op / ow, osc_conf * OSC_ONLY_DECAY),
        };
        self.p_ref = period;
        let est = Estimate { period_us: period, beat_us: t - (ph * period) as i64, conf };
        let adopt = adopt.map(|(o, _)| Seg { at: now, phase: o.phase_at(now), period_us: o.period_us, conf: o.conf });
        Target { est: Some(est), jump, adopt }
    }
}

/// The fold class of `period` against the reference `p0`: 0 = half the reference period
/// (double tempo), 1 = the same, 2 = double; None: incompatible (other music).
fn fold(period: f32, p0: f32) -> Option<usize> {
    if p0 <= 0.0 {
        return None;
    }
    let r = period / p0;
    [0.5f32, 1.0, 2.0].iter().position(|&k| abs(r / k - 1.0) < TEMPO_TOL)
}

/// (x / p) mod 1.
fn frac_of(x: i64, p: f32) -> f32 {
    let v = x as f32 / p;
    v - floor(v)
}

fn circ_dist(a: f32, b: f32) -> f32 {
    let d = abs(a - b);
    if d > 0.5 {
        1.0 - d
    } else {
        d
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wire::MAX_BODY;

    /// A clean 120 BPM kick, hop `h`.
    fn kick(h: i64, offset_hops: i64) -> f32 {
        if (h + offset_hops) % 50 == 0 {
            1.0
        } else {
            0.02
        }
    }

    fn run(nodes: &mut [Box<Node<4>>], secs: i64, mesh: bool) {
        let mut buf = [0u8; MAX_BODY];
        for n in nodes.iter_mut() {
            n.set_mesh(mesh);
        }
        for h in 0..secs * 100 {
            let t = h * HOP_US;
            for n in nodes.iter_mut() {
                n.feed(t, kick(h, 0), 0.0, 0.5);
                n.tick(t);
            }
            let mut out: Vec<(u16, Vec<u8>)> = vec![];
            for n in nodes.iter_mut() {
                while let Some(len) = n.pop_tx(&mut buf) {
                    out.push((n.me(), buf[..len].to_vec()));
                }
            }
            for (from, m) in out {
                for n in nodes.iter_mut() {
                    n.rx(t, from, &m);
                }
            }
        }
    }

    #[test]
    fn a_lone_node_is_the_same_code_with_one_input() {
        let mut v = vec![Box::new(Node::<4>::new(1))];
        run(&mut v, 20, false);
        let o = v[0].out(20_000_000).expect("a beat");
        assert!((o.bpm - 120.0).abs() < 1.0, "{o:?}");
        assert!(o.conf > 0.5);
        // On the beat: the kicks are at multiples of 500 ms.
        let ph = v[0].out(20_000_000).unwrap().phase;
        assert!(ph < 0.03 || ph > 0.97, "{ph}");
        // Alone it sends nothing.
        assert_eq!(v[0].stats.tx_onsets + v[0].stats.tx_models, 0);
    }

    #[test]
    fn meshed_nodes_render_the_same_beat() {
        let mut v: Vec<Box<Node<4>>> = (1..=3).map(|i| Box::new(Node::<4>::new(i))).collect();
        run(&mut v, 20, true);
        let t = 20_000_000;
        let raws: Vec<i64> = v.iter().map(|n| n.out(t).unwrap().raw).collect();
        for r in &raws {
            // Within 1 ms (1/500 beat at 120 BPM).
            assert!((r - raws[0]).abs() < FRAC / 500, "{raws:?}");
        }
        assert!(v.iter().all(|n| n.pool.n_active() == 3 && n.peers(t) == 2));
    }

    #[test]
    fn a_follower_without_a_microphone_renders_the_rooms_beat() {
        // Two listening nodes hear the kicks; a follower (Node<0>: no pool, no tracker)
        // only receives their packets, and must render the same beat.
        let mut ears: Vec<Box<Node<4>>> = (1..=2).map(|i| Box::new(Node::<4>::new(i))).collect();
        let mut f = Box::new(Node::<0>::new(9));
        let mut buf = [0u8; MAX_BODY];
        for n in ears.iter_mut() {
            n.set_mesh(true);
        }
        f.set_mesh(true);
        for h in 0..2000i64 {
            let t = h * HOP_US;
            for n in ears.iter_mut() {
                n.feed(t, kick(h, 0), 0.0, 0.5);
                n.tick(t);
            }
            f.tick(t);
            let mut out: Vec<(u16, Vec<u8>)> = vec![];
            for n in ears.iter_mut() {
                while let Some(len) = n.pop_tx(&mut buf) {
                    out.push((n.me(), buf[..len].to_vec()));
                }
            }
            // The follower sends models (so a mesh of followers still agrees), never onsets.
            while f.pop_tx(&mut buf).is_some() {}
            for (from, m) in out {
                for n in ears.iter_mut() {
                    n.rx(t, from, &m);
                }
                f.rx(t, from, &m);
            }
        }
        let t = 20_000_000;
        let o = f.out(t).expect("the follower renders a beat");
        assert!((o.bpm - 120.0).abs() < 1.0, "{o:?}");
        let r0 = ears[0].out(t).unwrap().raw;
        assert!((o.raw - r0).abs() < FRAC / 100, "within 5 ms of the listeners: {} vs {r0}", o.raw);
        assert_eq!(f.stats.tx_onsets, 0);
        assert!(f.stats.rx_models > 0);
        // Listeners don't count the follower as a stream.
        assert!(ears.iter().all(|n| n.pool.n_active() == 2));
    }

    #[test]
    fn debug_view_reports_the_pool_and_each_peers_phase() {
        let mut v: Vec<Box<Node<4>>> = (1..=2).map(|i| Box::new(Node::<4>::new(i))).collect();
        let mut buf = [0u8; MAX_BODY];
        assert_eq!(v[0].debug_view(0).n_peers, 0);
        for n in v.iter_mut() {
            n.set_mesh(true);
        }
        for h in 0..2000i64 {
            let t = h * HOP_US;
            for n in v.iter_mut() {
                n.feed(t, kick(h, 0), 0.0, 0.5);
                n.tick(t);
            }
            let mut out: Vec<(u16, Vec<u8>)> = vec![];
            for n in v.iter_mut() {
                while let Some(len) = n.pop_tx(&mut buf) {
                    out.push((n.me(), buf[..len].to_vec()));
                }
            }
            for (from, m) in out {
                for n in v.iter_mut() {
                    if n.me() != from {
                        n.rx(t, from, &m);
                    }
                }
            }
        }
        let d = v[0].debug_view(20_000_000);
        assert_eq!((d.me, d.mesh, d.mic, d.live_peers, d.n_peers), (1, true, true, 1, 1));
        assert_eq!(d.pool_streams, 2);
        for b in [d.pool_bpm, d.osc_bpm, d.out_bpm, d.consensus_bpm] {
            assert!((b - 120.0).abs() < 1.5, "{d:?}");
        }
        let p = d.peers[0];
        assert_eq!(p.node, 2);
        assert!((p.osc_bpm - 120.0).abs() < 1.5 && p.ev_conf > 0.0, "{p:?}");
        assert!(p.phase_diff.abs() < 0.02 && p.count_diff == 0, "the two flash together: {p:?}");
        assert!(d.stats.rx_models > 0 && d.stats.tx_onsets > 0);
    }

    #[test]
    fn rides_through_a_clock_step_without_relearning() {
        let mut n = Box::new(Node::<4>::new(1));
        let mut buf = [0u8; MAX_BODY];
        n.set_mesh(true);
        let mut off = 0i64;
        let mut conf_min = 1.0f32;
        for h in 0..3000i64 {
            if h == 1500 {
                // Mesh time steps 7.3 s forward (a join).
                off = 7_300_000;
                let before = n.out(h * HOP_US).unwrap().raw;
                n.clock_step(off);
                let after = n.out(h * HOP_US + off).unwrap().raw;
                assert!((after - before).abs() < FRAC / 1000, "no jump: {before} -> {after}");
            }
            let t = h * HOP_US + off;
            n.feed(t, kick(h, 0), 0.0, 0.5);
            n.tick(t);
            while n.pop_tx(&mut buf).is_some() {}
            if h > 1000 {
                conf_min = conf_min.min(n.out(t).unwrap().conf);
            }
        }
        let o = n.out(3000 * HOP_US + off).unwrap();
        assert!((o.bpm - 120.0).abs() < 1.0 && o.conf > 0.8, "{o:?}");
        assert!(conf_min > 0.6, "kept its lock through the step: {conf_min}");
        let ph = o.phase;
        assert!(ph < 0.03 || ph > 0.97, "on the kicks (in local time) {ph}");
    }

    #[test]
    fn follows_the_group_after_its_clock_gives_way() {
        // Two lamps ran apart, 20 s apart in mesh time. While that is unknown neither hears the
        // other (`set_mesh(false)`); then one steps to the other's time (mesh.md §6.2).
        const APART: i64 = 20_000_000;
        const START: i64 = 60_000_000;
        let mut a = Box::new(Node::<4>::new(1));
        let mut b = Box::new(Node::<0>::new(2));
        let mut c = Box::new(Node::<4>::new(3));
        a.set_mesh(true);
        let mut buf = [0u8; MAX_BODY];
        for h in 0..3000i64 {
            let ta = START + h * HOP_US;
            let off = if h < 1500 { -APART } else { 0 };
            if h == 1500 {
                let before = c.out(ta - APART).unwrap().raw;
                b.clock_step(APART);
                c.clock_step(APART);
                let after = c.out(ta).unwrap().raw;
                assert!((after - before).abs() < FRAC / 1000, "no jump: {before} -> {after}");
                b.set_mesh(true);
                c.set_mesh(true);
            }
            a.feed(ta, kick(h, 0), 0.0, 0.5);
            a.tick(ta);
            c.feed(ta + off, kick(h, 0), 0.0, 0.5);
            c.tick(ta + off);
            b.tick(ta + off);
            let mut out: Vec<(u16, Vec<u8>)> = vec![];
            while let Some(n) = a.pop_tx(&mut buf) {
                out.push((1, buf[..n].to_vec()));
            }
            while let Some(n) = c.pop_tx(&mut buf) {
                out.push((3, buf[..n].to_vec()));
            }
            while b.pop_tx(&mut buf).is_some() {}
            for (from, m) in out {
                a.rx(ta, from, &m);
                b.rx(ta + off, from, &m);
                c.rx(ta + off, from, &m);
            }
            if h == 1499 {
                assert!(b.out(ta + off).is_none(), "nothing taken from a clock it can't compare");
            }
        }
        let t = START + 3000 * HOP_US;
        let want = a.out(t).unwrap();
        assert!((want.bpm - 120.0).abs() < 1.0 && want.conf > 0.8, "{want:?}");
        for n in [b.out(t).unwrap(), c.out(t).unwrap()] {
            assert!((n.raw - want.raw).abs() < FRAC / 100, "within 5 ms: {n:?} vs {want:?}");
        }
    }

    #[test]
    fn sizes() {
        // The firmware's figures (beat-mesh.md): own + 6 neighbours; a badge pools 1.
        let s7 = core::mem::size_of::<Node<{ crate::pool::FW_STREAMS }>>();
        let s1 = core::mem::size_of::<Node<1>>();
        use core::mem::size_of;
        println!(
            "Node<7> {s7} B, Node<1> {s1} B; Tracker {} Scratch {} Pool<7> {} Pool<1> {} Renderer {} Model peers {}",
            size_of::<Tracker>(),
            size_of::<Scratch>(),
            size_of::<Pool<7>>(),
            size_of::<Pool<1>>(),
            size_of::<Renderer>(),
            size_of::<[Peer; PEERS]>()
        );
        assert!(s7 < 10 * 1024, "{s7}");
        assert!(s1 < 7 * 1024, "{s1}");
    }
}

#[cfg(test)]
mod bench {
    use super::*;
    use crate::wire::MAX_BODY;

    /// Host cost per node-hop with 7 meshed nodes (each pooling 7 streams). Run with
    /// `--ignored --nocapture`; the C6 figure in beat-mesh.md is estimated from op counts.
    #[test]
    #[ignore]
    fn cost_per_hop() {
        let mut v: Vec<Box<Node<7>>> = (1..=7).map(|i| Box::new(Node::<7>::new(i))).collect();
        for n in v.iter_mut() {
            n.set_mesh(true);
        }
        let mut buf = [0u8; MAX_BODY];
        let hops = 6000i64;
        let t0 = std::time::Instant::now();
        for h in 0..hops {
            let t = h * HOP_US;
            for (i, n) in v.iter_mut().enumerate() {
                let x = if (h + i as i64) % 50 == 0 { 1.0 } else { ((h * 7919 + i as i64 * 31) % 97) as f32 / 400.0 };
                n.feed(t, x, x * 0.5, 0.5);
                n.tick(t);
            }
            let mut out: Vec<(u16, Vec<u8>)> = vec![];
            for n in v.iter_mut() {
                while let Some(len) = n.pop_tx(&mut buf) {
                    out.push((n.me(), buf[..len].to_vec()));
                }
            }
            for (from, m) in out {
                for n in v.iter_mut() {
                    n.rx(t, from, &m);
                }
            }
        }
        let ns = t0.elapsed().as_nanos() as f64 / (hops as f64 * 7.0);
        println!("host: {ns:.0} ns per node-hop (7 streams pooled, 6 peers)");
    }
}
