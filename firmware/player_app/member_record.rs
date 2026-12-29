//! The member records (`DEVICE_LOG_MEMBER`, docs/design/mesh-messaging.md §5): what a member
//! is and runs, read through the gateway like the telemetry record (the agent's `get_mesh`
//! and `list_topics`). Fixed 40-byte little-endian records, each starting with its kind:
//!
//! ```text
//! IDENT      0: kind, caps u8, leds u16, firmware u32 (FNV-1a of the version), name [32]
//! VERSION    1: kind, 3 pad, version [36] (NUL-padded)
//! PROGRAM    2: kind, slot (0 deck A, 1 deck B, 2 driver), flags (bit 0 renders), mix u8
//!               (deck B's share of the crossfade, 0..255; deck rows), hash u32, id [32]
//! TOPIC      3: kind, role (0 publishes, 1 heard, 2 subscribed), width u8, flags (bit 0 mesh
//!               scope; subscribed: bits 4..7 the decks binding it), origin u16, rate x10 u16,
//!               age ms u32 (0xffffffff none), lost u16, latency p50 ms u16 (0xffff none),
//!               name length u8, name [23]
//! PUBLISHER  4: kind, flags (bit 0 mesh scope, bit 1 synthetic IMU), hz u16, sent u32,
//!               refused u32, prefix length u8, prefix [11], 16 pad
//! RULES      5: kind, rules in this row, rules in all, pad, 7 x (id u8, fingerprint u32), pad
//! ```
//!
//! The order is IDENT, VERSION, the programs, the schedule's RULES (one row at least, so an
//! empty schedule reads as empty), the subscriptions, then (with the mesh on) the PUBLISHER row, what it publishes and what it heard. A reader skips kinds it doesn't know.
//! Shared by the player (ffi.rs) and the mesh (mesh_topic.rs) crates: plain bytes, no deps.

/// The record layout (`DeviceLog.layout`).
pub const LAYOUT: u32 = 1;
/// Bytes per record (`DeviceLog.record_size`).
pub const SIZE: usize = 40;

pub const K_IDENT: u8 = 0;
pub const K_VERSION: u8 = 1;
pub const K_PROGRAM: u8 = 2;
pub const K_TOPIC: u8 = 3;
pub const K_PUBLISHER: u8 = 4;
pub const K_RULES: u8 = 5;

/// IDENT caps bits.
pub const CAP_IMU: u8 = 1;
pub const CAP_DRIVER: u8 = 2;
pub const CAP_DECKS: u8 = 4;
pub const CAP_TOPICS: u8 = 8;
pub const CAP_MESH: u8 = 16;
pub const CAP_P4: u8 = 32;

pub const SLOT_DECK_A: u8 = 0;
pub const SLOT_DECK_B: u8 = 1;
pub const SLOT_DRIVER: u8 = 2;

pub const ROLE_PUBLISHES: u8 = 0;
pub const ROLE_HEARD: u8 = 1;
pub const ROLE_SUBSCRIBED: u8 = 2;

/// Name bytes a TOPIC row holds (a topic name's maximum).
pub const TOPIC_NAME: usize = 23;
/// Prefix bytes a PUBLISHER row holds.
pub const PREFIX: usize = 11;
/// Rules a RULES row holds.
pub const RULES: usize = 7;

fn put(r: &mut [u8; SIZE], at: usize, b: &[u8], cap: usize) -> usize {
    let n = b.len().min(cap);
    r[at..at + n].copy_from_slice(&b[..n]);
    n
}

/// IDENT: `caps`, the LED count, the firmware word and the device name (cut at 32 bytes).
pub fn ident(caps: u8, leds: u16, firmware: u32, name: &[u8]) -> [u8; SIZE] {
    let mut r = [0u8; SIZE];
    r[0] = K_IDENT;
    r[1] = caps;
    r[2..4].copy_from_slice(&leds.to_le_bytes());
    r[4..8].copy_from_slice(&firmware.to_le_bytes());
    put(&mut r, 8, name, 32);
    r
}

/// VERSION: the firmware version string (cut at 36 bytes).
pub fn version(v: &[u8]) -> [u8; SIZE] {
    let mut r = [0u8; SIZE];
    r[0] = K_VERSION;
    put(&mut r, 4, v, 36);
    r
}

/// PROGRAM: what runs in `slot` (a deck or the driver), its hash and id (cut at 32 bytes).
pub fn program(slot: u8, renders: bool, mix: u8, hash: u32, id: &[u8]) -> [u8; SIZE] {
    let mut r = [0u8; SIZE];
    r[0] = K_PROGRAM;
    r[1] = slot;
    r[2] = renders as u8;
    r[3] = mix;
    r[4..8].copy_from_slice(&hash.to_le_bytes());
    put(&mut r, 8, id, 32);
    r
}

/// One TOPIC row's fields.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Topic<'a> {
    pub role: u8,
    pub width: u8,
    pub flags: u8,
    pub origin: u16,
    pub rate_x10: u16,
    pub age_ms: Option<u32>,
    pub lost: u16,
    pub lat_p50_ms: Option<u16>,
    pub name: &'a [u8],
}

/// TOPIC: one topic this member publishes, heard or subscribes to.
pub fn topic(t: &Topic<'_>) -> [u8; SIZE] {
    let mut r = [0u8; SIZE];
    r[0] = K_TOPIC;
    r[1] = t.role;
    r[2] = t.width;
    r[3] = t.flags;
    r[4..6].copy_from_slice(&t.origin.to_le_bytes());
    r[6..8].copy_from_slice(&t.rate_x10.to_le_bytes());
    r[8..12].copy_from_slice(&t.age_ms.unwrap_or(u32::MAX).min(u32::MAX).to_le_bytes());
    r[12..14].copy_from_slice(&t.lost.to_le_bytes());
    r[14..16].copy_from_slice(&t.lat_p50_ms.unwrap_or(u16::MAX).to_le_bytes());
    r[16] = put(&mut r, 17, t.name, TOPIC_NAME) as u8;
    r
}

/// PUBLISHER: how this member publishes (rate, scope, prefix) and what it sent.
pub fn publisher(hz: u16, mesh_scope: bool, fake: bool, sent: u32, refused: u32, prefix: &[u8]) -> [u8; SIZE] {
    let mut r = [0u8; SIZE];
    r[0] = K_PUBLISHER;
    r[1] = mesh_scope as u8 | (fake as u8) << 1;
    r[2..4].copy_from_slice(&hz.to_le_bytes());
    r[4..8].copy_from_slice(&sent.to_le_bytes());
    r[8..12].copy_from_slice(&refused.to_le_bytes());
    r[12] = put(&mut r, 13, prefix, PREFIX) as u8;
    r
}

/// RULES: up to [`RULES`] schedule rules (id, fingerprint) of `total`. A rule's fingerprint is
/// the same on two lamps when the rule is; nothing else about it is told.
pub fn rules(total: usize, rules: impl Iterator<Item = (u8, u32)>) -> [u8; SIZE] {
    let mut r = [0u8; SIZE];
    r[0] = K_RULES;
    r[2] = total as u8;
    for (e, (id, sum)) in r[4..].chunks_exact_mut(5).zip(rules) {
        e[0] = id;
        e[1..].copy_from_slice(&sum.to_le_bytes());
    }
    r[1] = r[4..].chunks_exact(5).filter(|e| e[0] != 0).count() as u8;
    r
}

#[cfg(test)]
mod tests {
    extern crate std;
    use super::*;

    #[test]
    fn rows_have_their_kind_and_fields_where_the_doc_says() {
        let i = ident(CAP_IMU | CAP_TOPICS, 300, 0xdead_beef, b"Rock");
        assert_eq!((i[0], i[1], u16::from_le_bytes([i[2], i[3]])), (K_IDENT, 9, 300));
        assert_eq!(u32::from_le_bytes([i[4], i[5], i[6], i[7]]), 0xdead_beef);
        assert_eq!(&i[8..12], b"Rock");
        assert_eq!(i[12], 0);
        // A name past 32 bytes is cut, never overruns.
        let long = [b'x'; 40];
        assert_eq!(&ident(0, 0, 0, &long)[8..], &[b'x'; 32][..]);
        let v = version(b"1.20.0-dev");
        assert_eq!((v[0], &v[4..14]), (K_VERSION, &b"1.20.0-dev"[..]));
        let p = program(SLOT_DECK_B, true, 128, 0x0102_0304, b"follow");
        assert_eq!(&p[..8], &[K_PROGRAM, 1, 1, 128, 4, 3, 2, 1]);
        assert_eq!(&p[8..14], b"follow");
        let t = topic(&Topic {
            role: ROLE_HEARD,
            width: 4,
            flags: 1,
            origin: 0x1a2b,
            rate_x10: 193,
            age_ms: Some(12),
            lost: 2,
            lat_p50_ms: None,
            name: b"imu/quat",
        });
        assert_eq!(&t[..8], &[K_TOPIC, 1, 4, 1, 0x2b, 0x1a, 193, 0]);
        assert_eq!(&t[8..16], &[12, 0, 0, 0, 2, 0, 0xff, 0xff]);
        assert_eq!((t[16], &t[17..25]), (8, &b"imu/quat"[..]));
        assert_eq!(&topic(&Topic { age_ms: None, ..Topic::default() })[8..12], &[0xff; 4]);
        let pb = publisher(20, false, true, 7, 1, b"rock/");
        assert_eq!(&pb[..13], &[K_PUBLISHER, 2, 20, 0, 7, 0, 0, 0, 1, 0, 0, 0, 5]);
        assert_eq!(&pb[13..18], b"rock/");
        let ru = rules(9, [(3u8, 0x0102_0304u32), (255, 7)].into_iter());
        assert_eq!(&ru[..14], &[K_RULES, 2, 9, 0, 3, 4, 3, 2, 1, 255, 7, 0, 0, 0]);
        assert_eq!(&rules(0, core::iter::empty())[..5], &[K_RULES, 0, 0, 0, 0]);
        // More than a row holds: cut, never overruns.
        assert_eq!(rules(24, (1..=24).map(|i| (i, u32::MAX)))[1], RULES as u8);
    }

    /// The same records, byte for byte, as web/tests/meshMember.test.ts decodes them (GOLDEN
    /// there): the app's and the agent's decoder reads what this module writes.
    #[test]
    fn the_web_decoder_golden() {
        const GOLDEN: [&str; 6] = [
            "00092c01efbeadde526f636b00000000000000000000000000000000000000000000000000000000",
            "01000000312e32302e302d6465760000000000000000000000000000000000000000000000000000",
            "0201018004030201666f6c6c6f770000000000000000000000000000000000000000000000000000",
            "030104012b1ac1000c0000000200ffff08696d752f71756174000000000000000000000000000000",
            "03020130ffff0000f40100000000ffff0a73686f772f6c6576656c00000000000000000000000000",
            "04021400070000000100000005726f636b2f00000000000000000000000000000000000000000000",
        ];
        let heard = Topic { role: ROLE_HEARD, width: 4, flags: 1, origin: 0x1a2b, rate_x10: 193, age_ms: Some(12), lost: 2, lat_p50_ms: None, name: b"imu/quat" };
        let subscribed = Topic { role: ROLE_SUBSCRIBED, width: 1, flags: 0x30, origin: 0xffff, age_ms: Some(500), lat_p50_ms: None, name: b"show/level", ..Topic::default() };
        let rows = [
            ident(CAP_IMU | CAP_TOPICS, 300, 0xdead_beef, b"Rock"),
            version(b"1.20.0-dev"),
            program(SLOT_DECK_B, true, 128, 0x0102_0304, b"follow"),
            topic(&heard),
            topic(&subscribed),
            publisher(20, false, true, 7, 1, b"rock/"),
        ];
        for (r, g) in rows.iter().zip(GOLDEN) {
            let hex: std::string::String = r.iter().map(|b| std::format!("{b:02x}")).collect();
            assert_eq!(hex, g);
        }
    }
}
