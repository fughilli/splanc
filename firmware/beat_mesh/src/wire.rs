//! The beat messages on the mesh's `BEAT` port (28; `splanc_mesh::ports::Port::Beat`).
//!
//! Splanc's port bodies are fixed-layout and big-endian with the message type first (the
//! rule of `splanc_mesh::msg`, `devlog`, `topo`): no protobuf on the mesh's app ports. The
//! rules the swarm wire states for its proto hold here too (shared/protocol/proto/
//! swarm_wire.proto, "Rules the schema relies on"):
//!
//! - **Frame budgets are worst cases and asserted** (the `const` asserts below and the
//!   tests): every message fits the smallest backhaul's payload, UWB's ~80 B (mesh.md §5.2),
//!   as well as 802.11's 200 B.
//! - **Fields never change meaning.** A newer sender may append fields; a reader ignores
//!   trailing bytes it does not know (the `decode`s check a minimum length, not an exact
//!   one). A new meaning gets a new message type.
//! - Unknown message types are dropped.
//!
//! | Type | Message  | Sent by               | Rate                | Bytes  |
//! | ---- | -------- | --------------------- | ------------------- | ------ |
//! | 0x01 | `Onsets` | every node with a mic | 4 Hz (25 hops each) | 13 + n |
//! | 0x02 | `Model`  | every node with a beat| 4 Hz                | 37     |

/// One quantized OSS hop that did not arrive.
pub const MISSING: u8 = 255;
pub const T_ONSETS: u8 = 0x01;
pub const T_MODEL: u8 = 0x02;
/// Hops in one `Onsets` (at most): 32 = 320 ms.
pub const MAX_HOPS: usize = 32;
/// The smallest app payload of any backhaul (UWB, mesh.md §5.2).
pub const UWB_PAYLOAD: usize = 80;
/// The 802.11 app payload (mesh.md §5.2; mesh_ffi's `P`).
pub const WIFI_PAYLOAD: usize = 200;

/// A node's onset stream: `n` consecutive hops, the first at mesh time `t0_us`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Onsets<'a> {
    pub seq: u8,
    /// The sender's own estimate of its stream's usefulness, 0..=255 (local tracker
    /// confidence × loudness): a pool's prior before it has measured the stream itself.
    pub quality: u8,
    /// Loudness 0..=255 (the contract's `level`).
    pub level: u8,
    pub t0_us: i64,
    pub hops: &'a [u8],
}

impl<'a> Onsets<'a> {
    pub const HEAD: usize = 1 + 1 + 1 + 1 + 8 + 1;
    pub const MAX_LEN: usize = Self::HEAD + MAX_HOPS;

    pub fn encode(&self, out: &mut [u8]) -> Option<usize> {
        let n = self.hops.len();
        if n == 0 || n > MAX_HOPS {
            return None;
        }
        let len = Self::HEAD + n;
        let o = out.get_mut(..len)?;
        o[0] = T_ONSETS;
        o[1] = self.seq;
        o[2] = self.quality;
        o[3] = self.level;
        o[4..12].copy_from_slice(&self.t0_us.to_be_bytes());
        o[12] = n as u8;
        o[13..].copy_from_slice(self.hops);
        Some(len)
    }

    pub fn decode(b: &'a [u8]) -> Option<Onsets<'a>> {
        if *b.first()? != T_ONSETS || b.len() < Self::HEAD {
            return None;
        }
        let n = b[12] as usize;
        if n == 0 || n > MAX_HOPS {
            return None;
        }
        Some(Onsets {
            seq: b[1],
            quality: b[2],
            level: b[3],
            t0_us: i64::from_be_bytes(b[4..12].try_into().ok()?),
            hops: b.get(13..13 + n)?,
        })
    }
}


/// A node's beat, gossiped to its neighbours: its oscillator (the clock it renders, as one
/// segment) and its evidence (what its own pooled tracker currently believes). Neighbours
/// couple their oscillators to both (crate::node).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Model {
    pub flags: u8,
    /// Bumped per message (orders and de-duplicates them).
    pub seq: u16,
    /// Oscillator segment: start (mesh µs), beat counter and fraction there, period.
    pub at_us: i64,
    pub beat: u32,
    pub frac: u16,
    pub period_us: u32,
    /// The oscillator's confidence 0..=255.
    pub conf: u8,
    /// Evidence: a beat (mesh µs) and the period this node's own pooled tracker measured,
    /// and its confidence (0 = no evidence of its own).
    pub ev_beat_us: i64,
    pub ev_period_us: u32,
    pub ev_conf: u8,
    /// Streams in the sender's pool (diagnostics).
    pub streams: u8,
}

impl Model {
    pub const LEN: usize = 1 + 1 + 2 + 8 + 4 + 2 + 4 + 1 + 8 + 4 + 1 + 1;
    pub const MAX_LEN: usize = Self::LEN;

    pub fn encode(&self, out: &mut [u8]) -> Option<usize> {
        let o = out.get_mut(..Self::LEN)?;
        o[0] = T_MODEL;
        o[1] = self.flags;
        o[2..4].copy_from_slice(&self.seq.to_be_bytes());
        o[4..12].copy_from_slice(&self.at_us.to_be_bytes());
        o[12..16].copy_from_slice(&self.beat.to_be_bytes());
        o[16..18].copy_from_slice(&self.frac.to_be_bytes());
        o[18..22].copy_from_slice(&self.period_us.to_be_bytes());
        o[22] = self.conf;
        o[23..31].copy_from_slice(&self.ev_beat_us.to_be_bytes());
        o[31..35].copy_from_slice(&self.ev_period_us.to_be_bytes());
        o[35] = self.ev_conf;
        o[36] = self.streams;
        Some(Self::LEN)
    }

    pub fn decode(b: &[u8]) -> Option<Model> {
        if *b.first()? != T_MODEL || b.len() < Self::LEN {
            return None;
        }
        let period_us = u32::from_be_bytes(b[18..22].try_into().ok()?);
        if period_us == 0 {
            return None;
        }
        Some(Model {
            flags: b[1],
            seq: u16::from_be_bytes([b[2], b[3]]),
            at_us: i64::from_be_bytes(b[4..12].try_into().ok()?),
            beat: u32::from_be_bytes(b[12..16].try_into().ok()?),
            frac: u16::from_be_bytes([b[16], b[17]]),
            period_us,
            conf: b[22],
            ev_beat_us: i64::from_be_bytes(b[23..31].try_into().ok()?),
            ev_period_us: u32::from_be_bytes(b[31..35].try_into().ok()?),
            ev_conf: b[35],
            streams: b[36],
        })
    }
}

/// The largest beat message.
pub const MAX_MSG: usize = if Onsets::MAX_LEN > Model::MAX_LEN { Onsets::MAX_LEN } else { Model::MAX_LEN };

// Frame budgets (worst cases): every message fits UWB's payload, so a mixed mesh carries it.
const _: () = assert!(Onsets::MAX_LEN <= UWB_PAYLOAD);
const _: () = assert!(Model::MAX_LEN <= UWB_PAYLOAD);
const _: () = assert!(MAX_MSG <= WIFI_PAYLOAD);

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips_and_worst_case_sizes() {
        let hops = [MISSING; MAX_HOPS];
        let o = Onsets { seq: 9, quality: 200, level: 17, t0_us: -5, hops: &hops };
        let mut b = [0u8; 256];
        let n = o.encode(&mut b).unwrap();
        assert_eq!(n, Onsets::MAX_LEN);
        assert_eq!(n, 45);
        assert_eq!(Onsets::decode(&b[..n]), Some(o));
        // Trailing bytes (a newer sender's fields) are ignored.
        assert_eq!(Onsets::decode(&b[..n + 3]), Some(o));
        assert!(Onsets::decode(&b[..n - 1]).is_none());

        let m = Model {
            flags: 0xFF,
            seq: 0xFFFE,
            at_us: i64::MAX,
            beat: u32::MAX,
            frac: u16::MAX,
            period_us: u32::MAX,
            conf: 255,
            ev_beat_us: i64::MIN,
            ev_period_us: 1,
            ev_conf: 7,
            streams: 7,
        };
        let n = m.encode(&mut b).unwrap();
        assert_eq!(n, Model::MAX_LEN);
        assert_eq!(n, 37);
        assert_eq!(Model::decode(&b[..n]), Some(m));
        assert_eq!(Model::decode(&b[..n + 5]), Some(m));
        assert!(Model::decode(&b[..n - 1]).is_none());
        // Types don't cross.
        assert!(Onsets::decode(&b[..n]).is_none());
        assert!(MAX_MSG <= UWB_PAYLOAD);
    }
}
