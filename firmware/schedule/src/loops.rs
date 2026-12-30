//! Loop mode (docs/design/loop-mode.md): a named playlist of stored effects that a
//! lamp cues and crossfades through by itself.
//!
//! - **The model and its wire form**: exactly the `Loop` / `LoopEntry` messages of
//!   ledmapper.proto, read in place here (no_std, no protobuf dependency). The
//!   firmware keeps each loop's body on flash (`/lfs/loop.<n>`); RAM holds only the
//!   running loop's [`LoopInfo`] (its timings, ~140 B).
//! - **Position is a pure function of time** (D-712): [`position`] maps "time since
//!   the anchor" to the cycle, the entry and its span. A lamp that rebooted, or a mesh
//!   member that joined late, computes the entry it would have been on.
//! - **Shuffle** ([`order`]): a permutation per cycle from (seed ^ id, cycle), integer
//!   only and identical on every lamp, that never starts a cycle with the entry that
//!   ended the previous one.
//! - **The planner** ([`Run`]): what to stage next, once per boundary, and the
//!   catch-up to the current entry after a start, a resume or a reboot.
//!
//! ```text
//! Loop { 1 id: uint32, 2 name: string (<= 24 B), 3 entries: LoopEntry (1..16),
//!        4 crossfade_ms: uint32 (0 = 3000), 5 curve: uint32 (0..3),
//!        6 color_mode: uint32 (0..1), 7 shuffle: bool, 8 seed: uint32 }
//! LoopEntry { 1 effect_id: string (1..64 B), 2 duration_s: uint32 (10..86400),
//!        3 crossfade_ms: uint32 (0 = the loop's; <= duration / 2, <= 600000),
//!        4 keypoint: string (<= 32 B), 5 uniforms: UniformValue (<= 6),
//!        6 brightness: float (0..1; 0 = leave it) }
//! ```

use crate::rule::{Fields, Writer, MAX_FADE_MS, WT_I32, WT_LEN, WT_VARINT};

/// Loops per lamp.
pub const MAX_LOOPS: usize = 4;
/// Entries per loop.
pub const MAX_ENTRIES: usize = 16;
/// Bytes of a loop's name.
pub const MAX_LOOP_NAME: usize = 24;
/// Bytes of an entry's effect id (the effect store's id length).
pub const MAX_EFFECT_ID: usize = 64;
/// Bytes of an entry's keypoint name (the keypoint store's name length).
pub const MAX_KEYPOINT: usize = 32;
/// Inline uniform overrides per entry.
pub const MAX_INLINE: usize = 6;
/// An entry's time on screen, s.
pub const MIN_ENTRY_S: u32 = 10;
pub const MAX_ENTRY_S: u32 = 86_400;
/// The fade of an entry that sets none and a loop that sets none, ms.
pub const DEFAULT_FADE_MS: u32 = 3_000;
/// The largest stored loop body (one littlefs block).
pub const BODY_CAP: usize = 4096;
/// Entries per get_loops page.
pub const PAGE_ENTRIES: usize = 8;

/// Why a loop was refused (LoopResult BAD_LOOP).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LoopError {
    /// Bad framing or wire types.
    Malformed,
    /// id 0 or > 255.
    BadId,
    /// No entries, or more than [`MAX_ENTRIES`].
    BadCount,
    /// An entry out of range: its index.
    BadEntry(u8),
    /// A header field out of range (name, curve, colour mode, fade).
    BadHeader,
}

/// One entry's timing (what the planner needs).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct Timing {
    pub duration_s: u32,
    /// Its incoming fade, resolved (the entry's, else the loop's, else the default).
    pub fade_ms: u32,
}

/// The compact form of a loop that RAM keeps for the running one.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LoopInfo {
    pub id: u8,
    pub n: u8,
    /// SetCrossfade.curve / .mode for every fade of the loop.
    pub curve: u8,
    pub color_mode: u8,
    pub shuffle: bool,
    pub seed: u32,
    pub timings: [Timing; MAX_ENTRIES],
}

impl LoopInfo {
    pub const EMPTY: LoopInfo = LoopInfo {
        id: 0,
        n: 0,
        curve: 0,
        color_mode: 0,
        shuffle: false,
        seed: 0,
        timings: [Timing {
            duration_s: 0,
            fade_ms: 0,
        }; MAX_ENTRIES],
    };

    pub fn entries(&self) -> &[Timing] {
        &self.timings[..self.n as usize]
    }

    /// One cycle, µs (at most 16 × 86400 s: no overflow).
    pub fn cycle_us(&self) -> i64 {
        self.entries().iter().map(|t| i64::from(t.duration_s) * 1_000_000).sum()
    }
}

/// One entry, read in place from a loop body.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct EntryView<'a> {
    pub effect_id: &'a [u8],
    /// A stored scene to cue instead (its own entry for this member; "" = none): then
    /// `effect_id` is what the editor last resolved it to, and may be empty.
    pub scene_id: &'a [u8],
    pub keypoint: &'a [u8],
    pub duration_s: u32,
    /// The entry's own fade (0 = the loop's).
    pub crossfade_ms: u32,
    pub brightness: f32,
    /// The entry body: its `uniforms = 5` fields are the UniformValue bodies
    /// ([`EntryView::uniforms`]).
    body: &'a [u8],
}

impl<'a> EntryView<'a> {
    /// The inline overrides: each a raw `UniformValue` message body.
    pub fn uniforms(&self) -> impl Iterator<Item = &'a [u8]> {
        Fields::new(self.body).filter(|f| f.number == 5 && f.wt == WT_LEN).map(|f| f.bytes)
    }

    fn decode(b: &'a [u8]) -> Result<EntryView<'a>, ()> {
        let mut e = EntryView {
            effect_id: &[],
            scene_id: &[],
            keypoint: &[],
            duration_s: 0,
            crossfade_ms: 0,
            brightness: 0.0,
            body: b,
        };
        let mut uniforms = 0usize;
        let mut fs = Fields::new(b);
        for f in fs.by_ref() {
            match (f.number, f.wt) {
                (1, WT_LEN) => e.effect_id = f.bytes,
                (2, WT_VARINT) => e.duration_s = u32::try_from(f.value).map_err(|_| ())?,
                (3, WT_VARINT) => e.crossfade_ms = u32::try_from(f.value).map_err(|_| ())?,
                (4, WT_LEN) => e.keypoint = f.bytes,
                (5, WT_LEN) => uniforms += 1,
                (6, WT_I32) => e.brightness = f32::from_bits(f.value as u32),
                (7, WT_LEN) => e.scene_id = f.bytes,
                (1..=7, _) => return Err(()),
                _ => {}
            }
        }
        if fs.bad
            || (e.effect_id.is_empty() && e.scene_id.is_empty())
            || e.scene_id.len() > crate::scenes::MAX_ID
            || core::str::from_utf8(e.scene_id).is_err()
            || e.effect_id.len() > MAX_EFFECT_ID
            || core::str::from_utf8(e.effect_id).is_err()
            || e.keypoint.len() > MAX_KEYPOINT
            || core::str::from_utf8(e.keypoint).is_err()
            || !(MIN_ENTRY_S..=MAX_ENTRY_S).contains(&e.duration_s)
            || e.crossfade_ms > MAX_FADE_MS
            || uniforms > MAX_INLINE
            || !(0.0..=1.0).contains(&e.brightness)
        {
            return Err(());
        }
        Ok(e)
    }
}

/// The header fields of a loop body (anything but the entries).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Header<'a> {
    pub id: u32,
    pub name: &'a [u8],
    pub crossfade_ms: u32,
    pub curve: u32,
    pub color_mode: u32,
    pub shuffle: bool,
    pub seed: u32,
    /// Entries present (whatever their validity).
    pub n_entries: usize,
}

/// Reads the header of a `Loop` body (no entry is validated).
pub fn header(b: &[u8]) -> Result<Header<'_>, LoopError> {
    let mut h = Header {
        id: 0,
        name: &[],
        crossfade_ms: 0,
        curve: 0,
        color_mode: 0,
        shuffle: false,
        seed: 0,
        n_entries: 0,
    };
    let mut fs = Fields::new(b);
    for f in fs.by_ref() {
        let v32 = || u32::try_from(f.value).map_err(|_| LoopError::BadHeader);
        match (f.number, f.wt) {
            (1, WT_VARINT) => h.id = u32::try_from(f.value).map_err(|_| LoopError::BadId)?,
            (2, WT_LEN) => h.name = f.bytes,
            (3, WT_LEN) => h.n_entries += 1,
            (4, WT_VARINT) => h.crossfade_ms = v32()?,
            (5, WT_VARINT) => h.curve = v32()?,
            (6, WT_VARINT) => h.color_mode = v32()?,
            (7, WT_VARINT) => h.shuffle = f.value != 0,
            (8, WT_VARINT) => h.seed = f.value as u32,
            (1..=8, _) => return Err(LoopError::Malformed),
            _ => {}
        }
    }
    if fs.bad {
        return Err(LoopError::Malformed);
    }
    Ok(h)
}

/// The raw `LoopEntry` bodies of a `Loop` body, in order.
pub fn entry_bodies(b: &[u8]) -> impl Iterator<Item = &[u8]> {
    Fields::new(b).filter(|f| f.number == 3 && f.wt == WT_LEN).map(|f| f.bytes)
}

/// Entry `i` of a (validated) loop body.
pub fn entry(b: &[u8], i: usize) -> Option<EntryView<'_>> {
    entry_bodies(b).nth(i).and_then(|e| EntryView::decode(e).ok())
}

/// Validates a whole `Loop` body and returns its compact form.
pub fn decode(b: &[u8]) -> Result<LoopInfo, LoopError> {
    let h = header(b)?;
    if h.id == 0 || h.id > 255 {
        return Err(LoopError::BadId);
    }
    if h.name.len() > MAX_LOOP_NAME
        || core::str::from_utf8(h.name).is_err()
        || h.curve > 3
        || h.color_mode > 1
        || h.crossfade_ms > MAX_FADE_MS
    {
        return Err(LoopError::BadHeader);
    }
    if h.n_entries == 0 || h.n_entries > MAX_ENTRIES {
        return Err(LoopError::BadCount);
    }
    let default_fade = if h.crossfade_ms == 0 {
        DEFAULT_FADE_MS
    } else {
        h.crossfade_ms
    };
    let mut info = LoopInfo {
        id: h.id as u8,
        n: h.n_entries as u8,
        curve: h.curve as u8,
        color_mode: h.color_mode as u8,
        shuffle: h.shuffle,
        seed: h.seed,
        ..LoopInfo::EMPTY
    };
    for (i, body) in entry_bodies(b).enumerate() {
        let e = EntryView::decode(body).map_err(|_| LoopError::BadEntry(i as u8))?;
        let fade = if e.crossfade_ms == 0 {
            default_fade
        } else {
            e.crossfade_ms
        };
        // The fade happens inside the entry's time on screen: at most half of it.
        if u64::from(fade) * 2 > u64::from(e.duration_s) * 1000 {
            return Err(LoopError::BadEntry(i as u8));
        }
        info.timings[i] = Timing {
            duration_s: e.duration_s,
            fade_ms: fade,
        };
    }
    Ok(info)
}

/// Writes a `Loop` body's header fields (no entries) from `h`.
pub fn write_header(w: &mut Writer, h: &Header) {
    w.uint(1, u64::from(h.id));
    w.bytes(2, h.name);
    w.uint(4, u64::from(h.crossfade_ms));
    w.uint(5, u64::from(h.curve));
    w.uint(6, u64::from(h.color_mode));
    w.uint(7, h.shuffle as u64);
    w.uint(8, u64::from(h.seed));
}

// -- shuffle -------------------------------------------------------------------------

fn mix(a: u32, k: u64) -> u32 {
    // splitmix64 of (a, k): a different, well-spread state per cycle.
    let mut z = (u64::from(a) << 32 | u64::from(a)) ^ k.wrapping_mul(0x9E37_79B9_7F4A_7C15);
    z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    z ^= z >> 31;
    (z as u32) | 1 // xorshift32 needs a non-zero state
}

fn xorshift(s: &mut u32) -> u32 {
    let mut x = *s;
    x ^= x << 13;
    x ^= x >> 17;
    x ^= x << 5;
    *s = x;
    x
}

fn raw_perm(key: u32, cycle: u64, n: usize) -> [u8; MAX_ENTRIES] {
    let mut p = [0u8; MAX_ENTRIES];
    for (i, v) in p.iter_mut().enumerate().take(n) {
        *v = i as u8;
    }
    let mut s = mix(key, cycle);
    for i in (1..n).rev() {
        let j = (xorshift(&mut s) % (i as u32 + 1)) as usize;
        p.swap(i, j);
    }
    p
}

/// The play order of cycle `cycle`: `order[slot]` = the entry index. In order without
/// shuffle; shuffled, a Fisher-Yates permutation of (seed ^ id, cycle) (xorshift32),
/// whose first entry is never the previous cycle's last (n >= 3; two entries keep one
/// fixed order, which alternates them anyway).
pub fn order(info: &LoopInfo, cycle: u64) -> [u8; MAX_ENTRIES] {
    let n = info.n as usize;
    if !info.shuffle || n <= 1 {
        let mut p = [0u8; MAX_ENTRIES];
        for (i, v) in p.iter_mut().enumerate().take(n) {
            *v = i as u8;
        }
        return p;
    }
    let key = info.seed ^ u32::from(info.id);
    if n == 2 {
        return raw_perm(key, 0, n);
    }
    let mut p = raw_perm(key, cycle, n);
    if cycle > 0 {
        // The swap below never moves slot n - 1, so the previous cycle's last entry
        // is its raw permutation's.
        let last = raw_perm(key, cycle - 1, n)[n - 1];
        if p[0] == last {
            p.swap(0, 1);
        }
    }
    p
}

// -- position ------------------------------------------------------------------------

/// Where a loop is at an instant.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Pos {
    /// Whole cycles since the anchor.
    pub cycle: u64,
    /// The position in the cycle's play order.
    pub slot: u8,
    /// The entry (index in the loop's entries).
    pub entry: u8,
    /// Its span on the anchor's time line: from the start of its incoming fade to the
    /// next entry's (µs, same domain as the anchor).
    pub start_us: i64,
    pub end_us: i64,
}

impl Pos {
    /// The same slot of the same cycle (one boundary).
    pub fn same_step(&self, o: &Pos) -> bool {
        self.cycle == o.cycle && self.slot == o.slot
    }
}

/// The entry showing at `now_us` of a loop anchored at `anchor_us` (both on one time
/// line, µs). Before the anchor it is the first entry, starting at the anchor. None for
/// an empty loop.
pub fn position(info: &LoopInfo, anchor_us: i64, now_us: i64) -> Option<Pos> {
    let cycle_us = info.cycle_us();
    if info.n == 0 || cycle_us <= 0 {
        return None;
    }
    let t = now_us.saturating_sub(anchor_us).max(0);
    let cycle = (t / cycle_us) as u64;
    let within = t % cycle_us;
    // cycle * cycle_us <= t, so no overflow.
    let cycle_start = anchor_us.saturating_add(t - within);
    let ord = order(info, cycle);
    let mut acc = 0i64;
    for slot in 0..info.n as usize {
        let e = ord[slot];
        let d = i64::from(info.timings[e as usize].duration_s) * 1_000_000;
        if within < acc + d || slot + 1 == info.n as usize {
            return Some(Pos {
                cycle,
                slot: slot as u8,
                entry: e,
                start_us: cycle_start.saturating_add(acc),
                end_us: cycle_start.saturating_add(acc + d),
            });
        }
        acc += d;
    }
    None
}

// -- the planner ---------------------------------------------------------------------

/// One step the firmware stages: load `entry` onto the hidden deck and glide to it over
/// `fade_ms`, starting at `at_us` (the anchor's time line).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Step {
    pub pos: Pos,
    pub at_us: i64,
    pub fade_ms: u32,
    /// A catch-up to the entry in force (a start, a resume, a reboot), due at once,
    /// not a boundary.
    pub catch_up: bool,
}

/// A running loop: its info, anchor and the step it last handed out.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Run {
    pub info: LoopInfo,
    pub anchor_us: i64,
    /// The step last handed out (None: catch up to the entry in force).
    pub last: Option<Pos>,
}

impl Run {
    pub fn new(info: LoopInfo, anchor_us: i64) -> Self {
        Run {
            info,
            anchor_us,
            last: None,
        }
    }

    /// The step to stage now, at most one per boundary: the catch-up to the entry in
    /// force when nothing was handed out yet (or [`Run::rejoin`]), else the next
    /// boundary once it is within `horizon_us`. A step onto the entry already showing
    /// (a one-entry loop, a cycle edge onto the same entry) is consumed silently.
    pub fn plan(&mut self, now_us: i64, horizon_us: i64) -> Option<Step> {
        let cur = position(&self.info, self.anchor_us, now_us)?;
        let Some(last) = self.last else {
            self.last = Some(cur);
            // Before the anchor (a start set a moment ahead): due at the anchor.
            let at = cur.start_us.max(now_us);
            return Some(Step {
                pos: cur,
                at_us: at,
                fade_ms: self.info.timings[cur.entry as usize].fade_ms,
                catch_up: cur.start_us <= now_us,
            });
        };
        // The next boundary after the last step handed out.
        let next = if last.same_step(&cur) || cur.end_us <= last.end_us {
            position(&self.info, self.anchor_us, last.end_us)?
        } else {
            // A boundary went by without a step (a pause that let it pass): the entry in
            // force now.
            cur
        };
        if next.same_step(&last) || next.start_us > now_us.saturating_add(horizon_us) {
            return None;
        }
        self.last = Some(next);
        if next.entry == last.entry {
            return None;
        }
        Some(Step {
            pos: next,
            at_us: next.start_us.max(now_us),
            fade_ms: self.info.timings[next.entry as usize].fade_ms,
            catch_up: next.start_us < now_us,
        })
    }

    /// Mark every boundary up to `now_us` as passed without a step (a live hold skips
    /// them; the next boundary after the hold steps normally). Returns the boundaries
    /// skipped (0 or 1 per call at the 4 Hz poll).
    pub fn pass(&mut self, now_us: i64) -> u32 {
        let Some(cur) = position(&self.info, self.anchor_us, now_us) else {
            return 0;
        };
        match self.last {
            // Already there, or a step handed out ahead of its boundary (it stays).
            Some(l) if cur.start_us <= l.start_us => 0,
            _ => {
                self.last = Some(cur);
                1
            }
        }
    }

    /// Fade back to the entry in force at the next [`Run::plan`] (a resume).
    pub fn rejoin(&mut self) {
        self.last = None;
    }

    /// Move onto another time line (uptime -> wall clock) without a visible change: the
    /// entry showing stays until the new time line's next boundary.
    pub fn reanchor(&mut self, anchor_us: i64, now_us: i64) {
        self.anchor_us = anchor_us;
        self.last = position(&self.info, anchor_us, now_us);
    }

    /// The same instants on a time line that reads `by_us` less (UTC -> uptime): nothing
    /// moves, the next boundary comes when it would have.
    pub fn shift(&mut self, by_us: i64) {
        self.anchor_us -= by_us;
        if let Some(l) = self.last.as_mut() {
            l.start_us -= by_us;
            l.end_us -= by_us;
        }
    }

    /// The entry showing per the last step (None before the first).
    pub fn showing(&self) -> Option<Pos> {
        self.last
    }
}
