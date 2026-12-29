//! Topics: generic publish/subscribe over the mesh (docs/design/mesh-messaging.md §2).
//!
//! A topic is a name (`imu/quat`, `beat/bpm`, `rock/spin`: `[a-z0-9_/]`, 1..=[`NAME_MAX`]
//! bytes) and a value of 1..=[`VALS_MAX`] floats, which covers every FX value (float, vecN,
//! quat, int and bool as the VM holds them, mat3/mat4, small arrays). Receivers keep the
//! **last value** of each topic and its age; nothing queues. A packet on
//! [`crate::ports::Port::Topic`] carries one publisher's records, stamped with mesh time (M4)
//! so a receiver knows each value's age on its own clock.
//!
//! **Scope.** A local-scope packet goes one hop (hop limit 0, never relayed): it reaches the
//! publisher's radio neighbours and costs N - 1 transmissions. A mesh-scope packet is
//! flooded, about N x (N - 1) transmissions, so local is the default (design §2.6).
//!
//! Wire (big-endian like the rest of the layer):
//!
//! ```text
//! 0     VERSION
//! 1     flags: bit 0 stamped (mesh time valid), bit 1 synthetic (test injection),
//!              bits 2-3 scope (0 local, 1 mesh)
//! 2     seq u16 (per publisher)
//! 4     stamp u32 (mesh time, low 32 bits, us)
//! 8     n u8, then n records: name length u8, name, kind u8, values
//!         kind: high nibble type (0 = f32), low nibble count - 1
//! ```
//!
//! A decoder takes a packet whole or not at all (a bad record drops it), rejects NaN, unknown
//! versions and types, and ignores trailing bytes (later additions append). Pure, no_std.

/// The wire version.
pub const VERSION: u8 = 1;
/// The stamp is mesh time (the publisher's mesh time was synced).
pub const F_STAMPED: u8 = 1;
/// Synthetic values (console `MESH TOPIC fake on`: the HITL's IMU on a rig without one).
pub const F_SYNTH: u8 = 2;
const SCOPE_SHIFT: u8 = 2;
const SCOPE_MASK: u8 = 3 << SCOPE_SHIFT;

/// Longest topic name (bytes): fits the uniform pool's and OSC's 24-byte names.
pub const NAME_MAX: usize = 23;
/// Most floats in one topic value (a mat4).
pub const VALS_MAX: usize = 16;
/// Header bytes before the records (with the record count).
pub const HEADER_LEN: usize = 9;
/// Value type: f32s.
pub const KIND_F32: u8 = 0;

/// Values a second while changing, by default.
pub const DEFAULT_HZ: u8 = 20;
/// The rate cap (console `MESH TOPIC hz`).
pub const MAX_HZ: u8 = 50;
/// An unchanged topic still goes out this often (receivers see it is alive).
pub const KEEPALIVE_US: i64 = 500_000;

/// A publisher that restarts counts from 0 again. A packet with an older sequence number is from
/// after a restart, not a late one, when its stamp says it was made this much after the last one.
pub const RESTART_MADE_US: i64 = 100_000;
/// Without a stamp (no mesh time yet): when nothing newer has come for two keepalives.
pub const RESTART_US: i64 = 2 * KEEPALIVE_US;
/// With a stamp that says "late", all the same after this silence: a stepped clock must not mute
/// a publisher. A recorded packet this lamp never took can pass once, until the next real one.
pub const RESTART_LATE_US: i64 = 10_000_000;

/// How far a packet travels.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum Scope {
    /// One hop: the publisher's radio neighbours (hop limit 0).
    #[default]
    Local,
    /// Flooded to the whole mesh.
    Mesh,
}

/// A valid topic name: `[a-z0-9_/]`, 1..=[`NAME_MAX`] bytes, not starting or ending in `/`.
pub fn valid_name(n: &[u8]) -> bool {
    !n.is_empty()
        && n.len() <= NAME_MAX
        && n[0] != b'/'
        && n[n.len() - 1] != b'/'
        && n.iter().all(|&c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'_' || c == b'/')
}

/// A packet's header.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Header {
    pub flags: u8,
    pub seq: u16,
    /// Mesh time (µs) at publication, low 32 bits (meaningful with [`F_STAMPED`]).
    pub stamp: u32,
}

impl Header {
    pub fn new(seq: u16, stamp: Option<i64>, scope: Scope, synth: bool) -> Header {
        let mut flags = match scope {
            Scope::Local => 0,
            Scope::Mesh => 1 << SCOPE_SHIFT,
        };
        if stamp.is_some() {
            flags |= F_STAMPED;
        }
        if synth {
            flags |= F_SYNTH;
        }
        Header { flags, seq, stamp: stamp.unwrap_or(0) as u32 }
    }

    pub fn scope(&self) -> Scope {
        if (self.flags & SCOPE_MASK) >> SCOPE_SHIFT == 1 {
            Scope::Mesh
        } else {
            Scope::Local
        }
    }

    /// Delivery latency (µs): receiver mesh time now minus the stamp (the low 32 bits wrap
    /// every 71 minutes; a difference within ±35 minutes is exact). None if unstamped.
    pub fn latency_us(&self, mesh_now_us: i64) -> Option<i32> {
        (self.flags & F_STAMPED != 0).then(|| (mesh_now_us as u32).wrapping_sub(self.stamp) as i32)
    }
}

/// Builds one packet.
pub struct Writer<'a> {
    out: &'a mut [u8],
    n: usize,
    records: u8,
}

impl<'a> Writer<'a> {
    /// None when `out` cannot hold the header.
    pub fn new(out: &'a mut [u8], h: Header) -> Option<Writer<'a>> {
        let o = out.get_mut(..HEADER_LEN)?;
        o[0] = VERSION;
        o[1] = h.flags;
        o[2..4].copy_from_slice(&h.seq.to_be_bytes());
        o[4..8].copy_from_slice(&h.stamp.to_be_bytes());
        o[8] = 0;
        Some(Writer { out, n: HEADER_LEN, records: 0 })
    }

    /// Bytes `push` would add for this record.
    pub fn record_len(name: &[u8], n_vals: usize) -> usize {
        2 + name.len() + 4 * n_vals
    }

    /// Append a record; false (and nothing written) when the name or values are invalid or it
    /// does not fit.
    pub fn push(&mut self, name: &[u8], vals: &[f32]) -> bool {
        if !valid_name(name) || vals.is_empty() || vals.len() > VALS_MAX || vals.iter().any(|v| !v.is_finite()) {
            return false;
        }
        let len = Self::record_len(name, vals.len());
        if self.records == u8::MAX || self.n + len > self.out.len() {
            return false;
        }
        let o = &mut self.out[self.n..self.n + len];
        o[0] = name.len() as u8;
        o[1..1 + name.len()].copy_from_slice(name);
        o[1 + name.len()] = (KIND_F32 << 4) | (vals.len() - 1) as u8;
        for (i, v) in vals.iter().enumerate() {
            let at = 2 + name.len() + 4 * i;
            o[at..at + 4].copy_from_slice(&v.to_be_bytes());
        }
        self.n += len;
        self.records += 1;
        self.out[8] = self.records;
        true
    }

    pub fn records(&self) -> u8 {
        self.records
    }

    /// The packet's length.
    pub fn len(&self) -> usize {
        self.n
    }

    pub fn is_empty(&self) -> bool {
        self.records == 0
    }
}

/// Decode a packet: its header, and `f(name, values)` for each record, but only when the whole
/// packet is valid (validated first, then delivered). Returns the header and the record count.
pub fn decode(b: &[u8], mut f: impl FnMut(&[u8], &[f32])) -> Option<(Header, u8)> {
    if b.len() < HEADER_LEN || b[0] != VERSION {
        return None;
    }
    let h = Header {
        flags: b[1],
        seq: u16::from_be_bytes([b[2], b[3]]),
        stamp: u32::from_be_bytes([b[4], b[5], b[6], b[7]]),
    };
    let n = b[8];
    // Pass 1: validate.
    let mut at = HEADER_LEN;
    for _ in 0..n {
        let (_, _, len) = record_at(b, at)?;
        at += len;
    }
    // Pass 2: deliver.
    let mut at = HEADER_LEN;
    let mut vals = [0.0f32; VALS_MAX];
    for _ in 0..n {
        let (name, k, len) = record_at(b, at)?;
        let vb = &b[at + 2 + name.len()..at + len];
        for (i, v) in vals[..k].iter_mut().enumerate() {
            *v = f32::from_be_bytes([vb[4 * i], vb[4 * i + 1], vb[4 * i + 2], vb[4 * i + 3]]);
        }
        f(name, &vals[..k]);
        at += len;
    }
    Some((h, n))
}

/// The record at `at`: (name, value count, byte length), checked.
fn record_at(b: &[u8], at: usize) -> Option<(&[u8], usize, usize)> {
    let nl = *b.get(at)? as usize;
    let name = b.get(at + 1..at + 1 + nl)?;
    if !valid_name(name) {
        return None;
    }
    let kind = *b.get(at + 1 + nl)?;
    if kind >> 4 != KIND_F32 {
        return None;
    }
    let k = (kind & 0x0f) as usize + 1;
    let vb = b.get(at + 2 + nl..at + 2 + nl + 4 * k)?;
    for w in vb.chunks_exact(4) {
        if !f32::from_be_bytes([w[0], w[1], w[2], w[3]]).is_finite() {
            return None;
        }
    }
    Some((name, k, 2 + nl + 4 * k))
}

/// When a publisher sends: at most `hz` packets a second while its values change, a
/// keepalive every [`KEEPALIVE_US`] while they don't, and an urgent change (an event counter
/// stepped) at the next slot.
#[derive(Clone, Copy, Debug)]
pub struct Pacer {
    /// Packets a second while changing (0: never send).
    pub hz: u8,
    last_us: Option<i64>,
}

impl Default for Pacer {
    fn default() -> Self {
        Pacer { hz: DEFAULT_HZ, last_us: None }
    }
}

impl Pacer {
    /// Set the rate (clamped to [`MAX_HZ`]).
    pub fn set_hz(&mut self, hz: u32) {
        self.hz = hz.min(MAX_HZ as u32) as u8;
    }

    /// The rate allows a packet now (check this before reading the source).
    pub fn slot_open(&self, now_us: i64) -> bool {
        self.hz != 0 && self.last_us.is_none_or(|last| now_us - last >= 1_000_000 / self.hz as i64)
    }

    /// Is a send due now? `changed`: the values moved since the last send.
    pub fn due(&self, now_us: i64, changed: bool) -> bool {
        if !self.slot_open(now_us) {
            return false;
        }
        match self.last_us {
            None => true,
            Some(last) => changed || now_us - last >= KEEPALIVE_US,
        }
    }

    /// A packet went out at `now_us`.
    pub fn sent(&mut self, now_us: i64) {
        self.last_us = Some(now_us);
    }
}

/// Whose turn it is when a publisher's topics don't all fit one packet: the topic sent longest
/// ago goes first, so each of them goes out within as many packets as the values need. `N` is
/// at most 16. Times are the low 32 bits of the uptime in ms.
#[derive(Clone, Copy, Debug)]
pub struct Turns<const N: usize> {
    at_ms: [u32; N],
    sent: u16,
}

impl<const N: usize> Default for Turns<N> {
    fn default() -> Self {
        Turns { at_ms: [0; N], sent: 0 }
    }
}

impl<const N: usize> Turns<N> {
    /// Time since topic `k` last went out; None when it never has.
    pub fn age_ms(&self, k: usize, now_ms: u32) -> Option<u32> {
        (self.sent & 1 << k != 0).then(|| now_ms.wrapping_sub(self.at_ms[k]))
    }

    /// Topic `k` is to go out even unchanged ([`KEEPALIVE_US`]).
    pub fn overdue(&self, k: usize, now_ms: u32) -> bool {
        self.age_ms(k, now_ms).is_none_or(|a| a >= (KEEPALIVE_US / 1000) as u32)
    }

    /// The next one of the topics in `left` (a bit each); None when it is empty.
    pub fn next(&self, left: u16, now_ms: u32) -> Option<usize> {
        // The lowest index of the oldest (never sent: the oldest of all).
        (0..N).filter(|k| left & 1 << k != 0).min_by_key(|&k| u32::MAX - self.age_ms(k, now_ms).unwrap_or(u32::MAX))
    }

    /// The topics in `done` went out.
    pub fn mark(&mut self, done: u16, now_ms: u32) {
        self.sent |= done;
        for k in (0..N).filter(|k| done & 1 << k != 0) {
            self.at_ms[k] = now_ms;
        }
    }
}

/// The IMU as a publisher (design §2.2): the native sensor's values as topics.
pub mod imu {
    /// Floats in the IMU's snapshot, in the order of [`TOPICS`].
    pub const N_VALS: usize = 16;
    /// (topic, first index, width). The same units as the local `imu_*` uniforms, in the map
    /// frame effects use (+Y up).
    pub const TOPICS: [(&str, usize, usize); 7] = [
        ("imu/quat", 0, 4),
        ("imu/gravity", 4, 3),
        ("imu/lin_accel", 7, 3),
        ("imu/gyro", 10, 3),
        ("imu/shake", 13, 1),
        ("imu/tap", 14, 1),
        ("imu/shake_count", 15, 1),
    ];
    /// Index of the event counters (a step is sent at the next slot).
    pub const EVENTS: [usize; 2] = [14, 15];

    /// Rotating, accelerating or shaking: thresholds well above an MPU-6050's resting noise.
    pub fn moving(v: &[f32; N_VALS]) -> bool {
        let sq = |a: &[f32]| a.iter().map(|x| x * x).sum::<f32>();
        sq(&v[10..13]) > 0.15 * 0.15 || sq(&v[7..10]) > 0.04 * 0.04 || v[13] > 0.01
    }

    /// A deterministic synthetic sample for `seq` (console `MESH TOPIC fake on`): the HITL
    /// checks the receiver's uniforms against it. gyro = (seq, seq mod 1000, 1); tap = seq / 20
    /// (one a second at 20 Hz); shake ramps 0..1 every 100 samples; the rest is an upright
    /// rock at rest.
    pub fn fake_vals(seq: u16) -> [f32; N_VALS] {
        let mut v = [0.0f32; N_VALS];
        v[0] = 1.0; // identity quat (w first, as the local imu_quat)
        v[5] = -1.0; // gravity: down (map frame, +Y up)
        v[10] = seq as f32;
        v[11] = (seq % 1000) as f32;
        v[12] = 1.0;
        v[13] = (seq % 100) as f32 / 100.0;
        v[14] = (seq / 20) as f32;
        v
    }
}

/// Latency histogram buckets (1 ms each; the last is "≥ 63 ms").
pub const LAT_BUCKETS: usize = 64;

/// A receiver's counters for one publisher (origin).
#[derive(Clone, Copy, Debug)]
pub struct RxStats {
    pub rx: u32,
    /// Older than or equal to the newest from that origin (out of order, or a duplicate).
    pub stale: u32,
    /// Sequence numbers skipped between consecutive packets from the origin (lost).
    pub lost: u32,
    pub origin: u16,
    pub last_seq: u16,
    pub first_us: i64,
    pub last_us: i64,
    /// When the last one was made, in local time (its arrival when it had no stamp).
    pub made_us: i64,
    pub lat_n: u32,
    pub lat_sum_us: i64,
    pub lat_min_us: i32,
    pub lat_max_us: i32,
    pub hist: [u16; LAT_BUCKETS],
}

impl Default for RxStats {
    fn default() -> Self {
        RxStats {
            rx: 0,
            stale: 0,
            lost: 0,
            origin: 0,
            last_seq: 0,
            first_us: 0,
            last_us: 0,
            made_us: 0,
            lat_n: 0,
            lat_sum_us: 0,
            lat_min_us: i32::MAX,
            lat_max_us: i32::MIN,
            hist: [0; LAT_BUCKETS],
        }
    }
}

impl RxStats {
    /// Take packet `seq` from `origin` received at local `now_us`: false if it is not newer
    /// than the last one from that origin (the caller drops it).
    pub fn accept(&mut self, origin: u16, seq: u16, now_us: i64, latency_us: Option<i32>) -> bool {
        // Not cut at 0: with the publisher's clock ahead this lies in the future, and only the
        // difference between two packets counts.
        let made_us = now_us - i64::from(latency_us.unwrap_or(0));
        if self.rx > 0 && origin == self.origin {
            let d = seq.wrapping_sub(self.last_seq);
            if d == 0 || d >= 0x8000 {
                let quiet = now_us - self.last_us;
                let restarted = match latency_us {
                    Some(_) => made_us - self.made_us >= RESTART_MADE_US || quiet >= RESTART_LATE_US,
                    None => quiet >= RESTART_US,
                };
                if !restarted {
                    self.stale += 1;
                    return false;
                }
            } else {
                self.lost += d as u32 - 1;
            }
        }
        if self.rx == 0 {
            self.first_us = now_us;
        }
        self.rx += 1;
        self.origin = origin;
        self.last_seq = seq;
        self.last_us = now_us;
        self.made_us = made_us;
        if let Some(l) = latency_us {
            self.lat_n += 1;
            self.lat_sum_us += l as i64;
            self.lat_min_us = self.lat_min_us.min(l);
            self.lat_max_us = self.lat_max_us.max(l);
            let b = (l.max(0) / 1000).min(LAT_BUCKETS as i32 - 1) as usize;
            self.hist[b] = self.hist[b].saturating_add(1);
        }
        true
    }

    /// Received packets a second, ×10 (between the first and the last).
    pub fn rate_x10(&self) -> u32 {
        let span = self.last_us - self.first_us;
        if self.rx < 2 || span <= 0 {
            return 0;
        }
        ((self.rx - 1) as i64 * 10_000_000 / span) as u32
    }

    /// The latency percentile `p` (0..100) in ms, from the histogram (bucket upper edge).
    pub fn lat_pct_ms(&self, p: u32) -> Option<u32> {
        let n: u32 = self.hist.iter().map(|&c| c as u32).sum();
        if n == 0 {
            return None;
        }
        let want = (n * p).div_ceil(100).max(1);
        let mut acc = 0;
        for (i, &c) in self.hist.iter().enumerate() {
            acc += c as u32;
            if acc >= want {
                return Some(i as u32 + 1);
            }
        }
        Some(LAT_BUCKETS as u32)
    }
}

/// Publishers a receiver tracks at once (a new one replaces the longest silent).
pub const ORIGINS: usize = 4;

/// A receiver's per-origin counters.
#[derive(Clone, Copy, Debug, Default)]
pub struct Origins {
    pub o: [RxStats; ORIGINS],
    /// Packets dropped as undecodable.
    pub bad: u32,
}

impl Origins {
    /// The counters for `origin`, taking the longest-silent slot for a new one.
    pub fn slot(&mut self, origin: u16) -> &mut RxStats {
        let i = match self.o.iter().position(|s| s.rx > 0 && s.origin == origin) {
            Some(i) => i,
            None => {
                let i = (0..ORIGINS).min_by_key(|&i| if self.o[i].rx == 0 { i64::MIN } else { self.o[i].last_us }).unwrap_or(0);
                self.o[i] = RxStats::default();
                i
            }
        };
        &mut self.o[i]
    }

    pub fn total_rx(&self) -> u32 {
        self.o.iter().map(|s| s.rx).sum()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn imu_packet(seq: u16, buf: &mut [u8]) -> usize {
        let v = imu::fake_vals(seq);
        let mut w = Writer::new(buf, Header::new(seq, Some(0xDEAD_0001), Scope::Local, true)).unwrap();
        for (name, i, n) in imu::TOPICS {
            assert!(w.push(name.as_bytes(), &v[i..i + n]));
        }
        w.len()
    }

    #[test]
    fn imu_round_trip_fits_one_packet() {
        let mut b = [0u8; 192];
        let n = imu_packet(1234, &mut b);
        assert_eq!(n, 158, "design §2.4: the IMU's seven topics in one 192 B payload");
        let mut got = std::vec::Vec::new();
        let (h, k) = decode(&b[..n], |name, v| got.push((std::string::String::from_utf8(name.to_vec()).unwrap(), v.to_vec()))).unwrap();
        assert_eq!(k, 7);
        assert_eq!((h.seq, h.stamp, h.scope()), (1234, 0xDEAD_0001, Scope::Local));
        assert!(h.flags & F_SYNTH != 0 && h.flags & F_STAMPED != 0);
        assert_eq!(got[3].0, "imu/gyro");
        assert_eq!(got[3].1, std::vec![1234.0, 234.0, 1.0]);
        // Trailing bytes are ignored.
        assert!(decode(&b[..n + 4], |_, _| {}).is_some());
    }

    #[test]
    fn a_bad_record_drops_the_whole_packet() {
        let mut b = [0u8; 192];
        let n = imu_packet(1, &mut b);
        let mut short = 0;
        assert!(decode(&b[..n - 1], |_, _| short += 1).is_none(), "truncated");
        assert_eq!(short, 0, "nothing delivered from a bad packet");
        let mut nan = b;
        let last = n - 4;
        nan[last..n].copy_from_slice(&f32::NAN.to_be_bytes());
        assert!(decode(&nan[..n], |_, _| panic!("delivered")).is_none(), "never a NaN into a uniform");
        let mut ver = b;
        ver[0] = 2;
        assert!(decode(&ver[..n], |_, _| {}).is_none(), "unknown version");
        let mut kind = b;
        kind[HEADER_LEN + 1 + 8] = 0x13; // imu/quat's kind byte: type 1
        assert!(decode(&kind[..n], |_, _| {}).is_none(), "unknown type");
        let mut name = b;
        name[HEADER_LEN + 1] = b'I';
        assert!(decode(&name[..n], |_, _| {}).is_none(), "bad name");
    }

    #[test]
    fn writer_refuses_bad_input_and_overflow() {
        let mut b = [0u8; 40];
        let mut w = Writer::new(&mut b, Header::new(0, None, Scope::Mesh, false)).unwrap();
        assert!(!w.push(b"Bad", &[1.0]));
        assert!(!w.push(b"a/", &[1.0]));
        assert!(!w.push(b"a", &[]));
        assert!(!w.push(b"a", &[f32::INFINITY]));
        assert!(!w.push(b"a", &[0.0; VALS_MAX + 1]));
        assert!(!w.push(&[b'a'; NAME_MAX + 1], &[1.0]));
        assert!(w.push(b"x/y", &[1.0, 2.0]), "13 bytes");
        assert!(w.push(b"x/z", &[3.0, 4.0]), "26 bytes");
        assert!(!w.push(b"x/w", &[5.0, 6.0]), "would pass 40");
        assert_eq!((w.records(), w.len()), (2, HEADER_LEN + 26));
        let (h, n) = decode(&b[..HEADER_LEN + 26], |_, _| {}).unwrap();
        assert_eq!((h.scope(), n, h.latency_us(5)), (Scope::Mesh, 2, None));
        assert!(Writer::new(&mut [0u8; 4], Header::new(0, None, Scope::Local, false)).is_none());
    }

    #[test]
    fn latency_wraps_and_needs_a_stamp() {
        let h = Header::new(0, Some((u32::MAX - 999) as i64), Scope::Local, false);
        assert_eq!(h.latency_us((1u64 << 32) as i64 + 4000), Some(5000));
        assert_eq!(Header::new(0, None, Scope::Local, false).latency_us(1), None);
    }

    #[test]
    fn names() {
        for ok in [&b"imu/quat"[..], b"beat/bpm", b"a", b"rock_1/spin_x"] {
            assert!(valid_name(ok), "{ok:?}");
        }
        for bad in [&b""[..], b"/a", b"a/", b"Imu", b"a b", b"a.b", &[b'a'; 24]] {
            assert!(!valid_name(bad), "{bad:?}");
        }
    }

    #[test]
    fn pacer_rate_keepalive_and_changes() {
        let mut p = Pacer::default();
        assert!(p.due(0, false), "first goes at once");
        p.sent(0);
        assert!(!p.due(49_000, true), "under 1/20 s");
        assert!(p.due(50_000, true), "changing: every 50 ms");
        assert!(!p.due(50_000, false), "unchanged: not yet");
        assert!(p.due(KEEPALIVE_US, false), "keepalive");
        p.set_hz(500);
        assert_eq!(p.hz, MAX_HZ);
        p.set_hz(0);
        assert!(!p.due(10_000_000, true), "off");
    }

    /// A publisher as the receiver hears it: (sequence number, made at, arrives at), µs.
    type Sent = (u16, i64, i64);

    /// `n` packets from `from_us` on, one every `every_us`, counting from 0 as after a start.
    fn sends(from_us: i64, every_us: i64, n: i64) -> Vec<Sent> {
        (0..n).map(|i| (i as u16, from_us + i * every_us, from_us + i * every_us + 12_000)).collect()
    }

    /// Feeds packets in order of arrival; returns the "made at" of those taken.
    fn feed(r: &mut RxStats, mut p: Vec<Sent>, stamped: bool) -> Vec<i64> {
        p.sort_by_key(|&(_, _, at)| at);
        p.iter().filter(|&&(q, made, at)| r.accept(7, q, at, stamped.then_some((at - made) as i32))).map(|&(_, made, _)| made).collect()
    }

    fn forward(taken: &[i64]) -> bool {
        taken.windows(2).all(|w| w[0] < w[1])
    }

    /// Restarted after minutes, at 20 Hz and at the keepalive's 2 Hz, with and without mesh
    /// time: its first packet is taken, and no value ever goes back.
    #[test]
    fn a_restarted_publisher_is_heard_at_once() {
        for every in [50_000, KEEPALIVE_US] {
            for stamped in [true, false] {
                let mut r = RxStats::default();
                let first = sends(0, every, 7147);
                let back = first.last().unwrap().1 + 3_000_000;
                let all = [first, sends(back, every, 200)].concat();
                let n = all.len();
                let taken = feed(&mut r, all, stamped);
                assert_eq!((taken.len(), r.stale, r.lost), (n, 0, 0), "every {every} stamped {stamped}");
                assert!(forward(&taken));
            }
        }
    }

    /// With mesh time even a restart shorter than a second is seen, and a packet that hangs
    /// for seconds in a quiet spell moves nothing back.
    #[test]
    fn the_stamp_tells_a_restart_from_a_late_packet() {
        let mut r = RxStats::default();
        assert_eq!(feed(&mut r, [sends(0, 50_000, 100), sends(5_200_000, 50_000, 5)].concat(), true).len(), 105);
        let t = r.last_us;
        assert!(!r.accept(7, 2, t + 3_000_000, Some(3_100_000)), "late by 3 s, nothing newer since");
        assert!(!r.accept(7, 4, t + 3_000_100, Some(3_012_050)), "the last one again");
        assert!(r.accept(7, 5, t + 3_100_000, Some(12_000)));
    }

    /// The publisher's mesh time is 300 ms ahead of ours, so every packet seems to come from the
    /// future: one held up while the two after its successor are lost still moves nothing back.
    #[test]
    fn a_clock_ahead_of_ours_lets_no_late_packet_in() {
        let mut r = RxStats::default();
        let sent = |i: i64, late: i64| (i as u16, 50_000 * i + 12_000 + late, Some((12_000 + late - 300_000) as i32));
        for (q, at, lat) in [sent(0, 0), sent(1, 0), sent(2, 0), sent(3, 0), sent(5, 0)] {
            assert!(r.accept(7, q, at, lat));
        }
        let (q, at, lat) = sent(4, 163_000);
        assert!(!r.accept(7, q, at, lat), "held up by 163 ms");
        let (q, at, lat) = sent(8, 0);
        assert!(r.accept(7, q, at, lat));
        // And its restart is still heard at once.
        assert!(r.accept(7, 0, at + 2_000_000, lat));
    }

    /// A stepped clock makes every stamp look late: after ten seconds it is heard all the same.
    #[test]
    fn a_stepped_clock_mutes_no_publisher() {
        let mut r = RxStats::default();
        feed(&mut r, sends(0, 50_000, 1000), true);
        let t = r.last_us + 2_000_000;
        let heard = (0..400).find(|&i| r.accept(7, i as u16, t + 50_000 * i, Some(60_000_000)));
        assert_eq!(heard, Some(160), "10 s after the last one");
    }

    /// The receiver restarts, and then both: it starts from whatever comes first.
    #[test]
    fn a_restarted_receiver_starts_anywhere() {
        for stamped in [true, false] {
            let mut r = RxStats::default();
            assert_eq!(feed(&mut r, sends(0, 50_000, 5000).split_off(4000), stamped).len(), 1000);
            let mut r = RxStats::default();
            assert_eq!(feed(&mut r, sends(900_000_000, 50_000, 100), stamped).len(), 100);
        }
    }

    /// 30 % lost, every fifth copied, every seventh held up for 170 ms, a restart in between:
    /// each is taken at most once, values only go forward, and the restart is heard within 1 s.
    #[test]
    fn loss_copies_and_late_packets_over_a_restart() {
        for stamped in [true, false] {
            let mut rng = 0x2369_u32;
            let mut roll = || {
                rng ^= rng << 13;
                rng ^= rng >> 17;
                rng ^= rng << 5;
                rng % 100
            };
            let back = 6000 * 50_000 + 3_000_000;
            let mut air = Vec::new();
            for (i, p) in [sends(0, 50_000, 6000), sends(back, 50_000, 6000)].concat().into_iter().enumerate() {
                if roll() < 30 {
                    continue;
                }
                let late = if i % 7 == 0 { 170_000 } else { 0 };
                air.push((p.0, p.1, p.2 + late));
                if i % 5 == 0 {
                    air.push((p.0, p.1, p.2 + late + 40_000));
                }
            }
            let mut r = RxStats::default();
            let taken = feed(&mut r, air, stamped);
            assert!(forward(&taken), "stamped {stamped}");
            assert!(taken.len() > 6500, "{}", taken.len());
            let first = taken.iter().find(|&&t| t >= back).unwrap();
            assert!(first - back < 1_000_000, "{}", first - back);
        }
    }

    /// Two publishers of one topic: one restarts, the other's count is untouched.
    #[test]
    fn a_restart_leaves_the_other_publisher_alone() {
        let mut o = Origins::default();
        for i in 0..4000i64 {
            let t = 50_000 * i;
            // 7 is off from 100 s to 103 s and starts at 0 again.
            let q = if t < 100_000_000 { Some(i) } else { (t >= 103_000_000).then(|| i - 2060) };
            if let Some(q) = q {
                assert!(o.slot(7).accept(7, q as u16, t, Some(9_000)), "{i}");
            }
            assert!(o.slot(9).accept(9, i as u16, t + 20_000, Some(9_000)));
        }
        assert_eq!((o.slot(7).rx, o.slot(7).stale), (3940, 0));
        assert_eq!((o.slot(9).rx, o.slot(9).stale, o.slot(9).lost), (4000, 0, 0));
    }

    /// The IMU and a tap driver under `rock/` need two packets (#2369): every topic goes out
    /// within two slots, whatever the clock's wrap.
    #[test]
    fn turns_reach_every_topic() {
        let mut names: Vec<(&str, usize)> = imu::TOPICS.iter().map(|t| (t.0, t.2)).collect();
        names.extend([("pad/taps", 1), ("pad/level", 1)]);
        let all = (1u16 << names.len()) - 1;
        let mut t = Turns::<11>::default();
        let mut last = [0usize; 9];
        for slot in 1..200usize {
            let now = (u32::MAX - 5_000).wrapping_add(50 * slot as u32);
            let mut b = [0u8; 192];
            let mut w = Writer::new(&mut b, Header::new(slot as u16, None, Scope::Local, false)).unwrap();
            let (mut left, mut done) = (all, 0u16);
            while let Some(k) = t.next(left, now) {
                left &= !(1 << k);
                if w.push(format!("rock/{}", names[k].0).as_bytes(), &[1.0; 4][..names[k].1]) {
                    done |= 1 << k;
                }
            }
            t.mark(done, now);
            for (k, l) in last.iter_mut().enumerate() {
                if done & 1 << k != 0 {
                    *l = slot;
                }
                assert!(slot - *l < 2, "topic {} waits more than two slots at {slot}", names[k].0);
            }
        }
        assert!(!t.overdue(0, t.at_ms[0].wrapping_add(499)) && t.overdue(0, t.at_ms[0].wrapping_add(500)));
        assert!(t.overdue(9, 0) && t.age_ms(9, 0).is_none(), "never sent");
    }

    #[test]
    fn rx_latest_wins_losses_rate_and_percentiles() {
        let mut r = RxStats::default();
        assert!(r.accept(7, 10, 1_000_000, Some(3_500)));
        assert!(!r.accept(7, 10, 1_010_000, Some(3_500)), "duplicate");
        assert!(!r.accept(7, 9, 1_020_000, Some(3_500)), "older");
        assert!(r.accept(7, 13, 1_150_000, Some(8_200)), "two lost");
        assert_eq!((r.rx, r.stale, r.lost), (2, 2, 2));
        assert!(!r.accept(7, 0xFFFF, 1_200_000, None), "far behind: stale");
        assert_eq!(r.rate_x10(), 10 * 10_000_000 / 1_500_000);
        assert_eq!((r.lat_min_us, r.lat_max_us, r.lat_n), (3_500, 8_200, 2));
        assert_eq!(r.lat_pct_ms(50), Some(4));
        assert_eq!(r.lat_pct_ms(100), Some(9));
        let mut w = RxStats::default();
        assert!(w.accept(1, 0xFFFF, 0, None));
        assert!(w.accept(1, 0, 1, None), "seq wrap is just the next one");
        assert_eq!(w.lost, 0);
    }

    #[test]
    fn origins_track_each_publisher() {
        let mut o = Origins::default();
        assert!(o.slot(1).accept(1, 5, 10, None));
        assert!(o.slot(2).accept(2, 5, 20, None), "another origin, its own sequence");
        assert!(!o.slot(1).accept(1, 5, 30, None), "origin 1's duplicate");
        for (k, id) in [3u16, 4, 5].iter().enumerate() {
            assert!(o.slot(*id).accept(*id, 1, 40 + k as i64, None));
        }
        // Five origins in four slots: the longest silent (1, last at 10) went.
        assert!(o.o.iter().all(|s| s.origin != 1));
        assert_eq!(o.total_rx(), 4);
    }

    #[test]
    fn rest_is_not_moving() {
        let mut v = [0.0; imu::N_VALS];
        v[0] = 1.0;
        v[5] = -1.0;
        assert!(!imu::moving(&v));
        v[11] = 0.2;
        assert!(imu::moving(&v));
    }
}
