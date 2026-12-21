//! Member updates through a relay member (docs/design/mesh-discovery-invite.md §19.7, owner
//! decision D-921: multi-hop in v1). A member the gateway can't hear on Wi-Fi still has a
//! member that does: that member (the relay) runs the one-hop tunnel to the target's loader
//! (§19.2, its own proxy), and the gateway sends it the app's tunnel messages over the mesh.
//! The loader's replies come back the same way.
//!
//! - The gateway's admin command [`crate::member_ota::OtaRelay`] (sealed, admin-only) names
//!   the target and carries the tunnel session (tag, key K). The relay checks that it hears
//!   the target, arms its proxy and answers [`READY`] with its Wi-Fi MAC. Only then does the
//!   gateway send the target its handoff, naming the relay as the proxy.
//! - Each tunnel message (up to an `ota_chunk`, 4 KB and its envelope) goes as pieces of
//!   one mesh payload, unicast on the `BULK` port with want-ack: the mesh's end-to-end ack
//!   and retries carry each piece, the bulk pacing and priority keep control and time
//!   first, and nothing uses a fan-out op slot. A message with no reply for [`RESEND_US`]
//!   goes again (the relay keeps what it has; a finished one's reply is sent again).
//! - Window 1, as the tunnel: the next message goes once the last one's reply came.
//!
//! Trust: the pieces travel inside the mesh envelope, so only members can send them; the
//! session tag names the update. The image's authenticity is the manifest's signature,
//! which the target's loader checks, and the tunnel's frames carry K's MAC, so neither the
//! relay nor another member can make the loader take anything the admin did not sign.
//!
//! Wire (big-endian, like the rest of the layer):
//!
//! ```text
//! 0   T_SEG (gateway -> relay) | T_BACK (relay -> gateway)
//! 1   session tag, u32
//! 5   seq, u16: the message (T_SEG) or the message replied to (T_BACK); READY: the report
//! 7   piece index, u8      8  pieces, u8
//! 9   piece size, u8 (every piece but the last carries exactly this many bytes)
//! 10  message length, u16
//! 12  bytes
//! READY's bytes: ok u8 (1: armed, 0: the relay does not hear the target), the relay's MAC.
//! ```
//!
//! No allocation: the message buffers are the caller's (the firmware's proxy buffer, which
//! exists only during an update).

use crate::backhaul::NodeId;

pub const T_SEG: u8 = b'u';
pub const T_BACK: u8 = b'v';
pub const HEAD: usize = 12;
/// `seq` of the relay's ready report.
pub const READY: u16 = 0xFFFF;
/// Pieces per message (one bit each).
pub const MAX_PIECES: usize = 64;
/// The longest reply the gateway keeps (splanc_ota::tunnel::MAX_REPLY).
pub const MAX_REPLY: usize = 256;
/// A message with no reply this long after its last piece went is sent again: the relay's
/// tunnel retries for 2 s (8 x 250 ms), and the mesh's own retries come before that.
pub const RESEND_US: i64 = 6_000_000;
/// Sends of one message before the update fails (the app's resend starts it again).
pub const TRIES: u8 = 5;
/// No ready report this long: the relay command goes again.
pub const REARM_US: i64 = 4_000_000;
/// No ready report this long: no member near the target answered.
pub const ARM_US: i64 = 15_000_000;

/// Bytes of message per piece on a mesh of `max_payload`.
pub const fn piece_size(max_payload: usize) -> usize {
    let s = max_payload.saturating_sub(HEAD);
    if s > 255 {
        255
    } else {
        s
    }
}

/// The longest message a piece size can carry.
pub const fn max_message(size: usize) -> usize {
    size * MAX_PIECES
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Piece<'a> {
    pub kind: u8,
    pub tag: u32,
    pub seq: u16,
    pub idx: u8,
    pub n: u8,
    pub size: u8,
    pub len: u16,
    pub bytes: &'a [u8],
}

impl<'a> Piece<'a> {
    pub fn parse(b: &'a [u8]) -> Option<Piece<'a>> {
        if b.len() < HEAD || (b[0] != T_SEG && b[0] != T_BACK) {
            return None;
        }
        let p = Piece {
            kind: b[0],
            tag: u32::from_be_bytes([b[1], b[2], b[3], b[4]]),
            seq: u16::from_be_bytes([b[5], b[6]]),
            idx: b[7],
            n: b[8],
            size: b[9],
            len: u16::from_be_bytes([b[10], b[11]]),
            bytes: &b[HEAD..],
        };
        // A piece is where its index says, every one full but the last.
        let (n, size, len) = (p.n as usize, p.size as usize, p.len as usize);
        if n == 0 || n > MAX_PIECES || size == 0 || p.idx >= p.n || len > n * size || (len <= (n - 1) * size && !(len == 0 && n == 1)) {
            return None;
        }
        let want = if p.idx + 1 == p.n { len - (n - 1) * size } else { size };
        (p.bytes.len() >= want).then(|| Piece { bytes: &p.bytes[..want], ..p })
    }

    /// Piece `idx` of `msg` cut in `size`-byte pieces, into `out`; its length.
    pub fn write(kind: u8, tag: u32, seq: u16, msg: &[u8], size: usize, idx: usize, out: &mut [u8]) -> Option<usize> {
        let n = msg.len().div_ceil(size).max(1);
        if size == 0 || size > 255 || n > MAX_PIECES || idx >= n || msg.len() > u16::MAX as usize {
            return None;
        }
        let part = &msg[(idx * size).min(msg.len())..((idx + 1) * size).min(msg.len())];
        let o = out.get_mut(..HEAD + part.len())?;
        o[0] = kind;
        o[1..5].copy_from_slice(&tag.to_be_bytes());
        o[5..7].copy_from_slice(&seq.to_be_bytes());
        o[7] = idx as u8;
        o[8] = n as u8;
        o[9] = size as u8;
        o[10..12].copy_from_slice(&(msg.len() as u16).to_be_bytes());
        o[HEAD..].copy_from_slice(part);
        Some(HEAD + part.len())
    }
}

/// The relay's ready report.
pub fn write_ready(tag: u32, ok: bool, mac: &[u8; 6], out: &mut [u8]) -> Option<usize> {
    let mut b = [0u8; 7];
    b[0] = ok as u8;
    b[1..].copy_from_slice(mac);
    Piece::write(T_BACK, tag, READY, &b, 7, 0, out)
}

/// Reassembles one message at a time from its pieces into the caller's buffer.
#[derive(Clone, Copy, Debug, Default)]
pub struct Reassembly {
    seq: Option<u16>,
    have: u64,
    n: u8,
    len: u16,
    complete: bool,
}

/// What a piece did to a [`Reassembly`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Got {
    /// Not part of anything (a stale message, or it does not fit the buffer).
    Nothing,
    /// Taken; the message is not whole yet.
    Partial,
    /// The message `seq` is whole: `len` bytes in the buffer.
    Whole { seq: u16, len: usize },
    /// A piece of the message already whole (the sender missed our answer).
    Again { seq: u16 },
    /// Relay: the gateway sent again a message the proxy gave up on (the loader did not
    /// answer, e.g. its handoff came late): send the `len` bytes still in the buffer again.
    Resend { seq: u16, len: usize },
}

impl Reassembly {
    pub fn on_piece(&mut self, p: &Piece<'_>, buf: &mut [u8]) -> Got {
        if self.seq == Some(p.seq) && self.complete {
            return Got::Again { seq: p.seq };
        }
        let size = p.size as usize;
        let at = p.idx as usize * size;
        if at + p.bytes.len() > buf.len() || p.len as usize > buf.len() {
            return Got::Nothing;
        }
        if self.seq != Some(p.seq) || self.n != p.n || self.len != p.len {
            // A new message (the sender only moves on once the last one is answered).
            *self = Reassembly { seq: Some(p.seq), have: 0, n: p.n, len: p.len, complete: false };
        }
        buf[at..at + p.bytes.len()].copy_from_slice(p.bytes);
        self.have |= 1 << p.idx;
        let all = if p.n as usize == 64 { u64::MAX } else { (1u64 << p.n) - 1 };
        if self.have == all {
            self.complete = true;
            return Got::Whole { seq: p.seq, len: p.len as usize };
        }
        Got::Partial
    }

    /// Forget the message (its buffer is about to be reused).
    pub fn reset(&mut self) {
        *self = Reassembly::default();
    }
}

/// Where the gateway's relayed update stands, as the app's poll reports it
/// (`MeshAdminResult.value`, the proxy's states plus [`OutState::Unreachable`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OutState {
    /// The relay command went; no ready report yet.
    Arming,
    Idle,
    Sending,
    Done,
    Failed,
    /// No member near the target answered (or the one asked does not hear it).
    Unreachable,
}

impl OutState {
    /// The app's value: 0 idle, 1 sending (arming too), 2 done, 3 failed, 4 unreachable.
    pub fn value(self, queued: bool) -> u32 {
        match self {
            OutState::Idle => 0,
            OutState::Arming if !queued => 0,
            OutState::Arming | OutState::Sending => 1,
            OutState::Done => 2,
            OutState::Failed => 3,
            OutState::Unreachable => 4,
        }
    }
}

/// What the gateway must do next for its relayed update.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OutAction {
    /// Send the relay command again (it or the report was lost).
    Rearm,
    /// The relay is ready (its MAC): send the target its handoff naming it as the proxy.
    /// Again on each resend until the loader first answers: the handoff is a sealed
    /// broadcast without an ack, and a target that already took one is in its loader, off
    /// the mesh, so a repeat costs nothing.
    Handoff([u8; 6]),
}

/// The gateway's end of a relayed update: one message at a time to the relay, its reply back.
#[derive(Clone, Copy, Debug)]
pub struct Out {
    pub relay: NodeId,
    pub target: NodeId,
    pub tag: u32,
    pub state: OutState,
    pub relay_mac: Option<[u8; 6]>,
    /// The app's last message (the firmware closes an update that went quiet).
    pub last_us: i64,
    /// A message waiting for the relay to be ready.
    queued: bool,
    /// The loader answered at least once (its handoff arrived).
    answered: bool,
    seq: u16,
    len: usize,
    size: usize,
    next: usize,
    sent_all_us: Option<i64>,
    tries: u8,
    since_us: i64,
    armed_us: i64,
    reply: [u8; MAX_REPLY],
    reply_len: usize,
    rx: Reassembly,
    pub stats: OutStats,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct OutStats {
    pub messages: u32,
    pub pieces: u32,
    pub resends: u32,
    pub rearms: u32,
    pub handoffs: u32,
}

impl Out {
    /// The relay command just went to `relay` (for `target`, session `tag`).
    pub fn new(relay: NodeId, target: NodeId, tag: u32, now_us: i64) -> Out {
        Out {
            relay,
            target,
            tag,
            state: OutState::Arming,
            relay_mac: None,
            last_us: now_us,
            queued: false,
            answered: false,
            seq: 0,
            len: 0,
            size: 0,
            next: 0,
            sent_all_us: None,
            tries: 0,
            since_us: now_us,
            armed_us: now_us,
            reply: [0; MAX_REPLY],
            reply_len: 0,
            rx: Reassembly::default(),
            stats: OutStats::default(),
        }
    }

    pub fn value(&self) -> u32 {
        self.state.value(self.queued)
    }

    /// The app's next message (`len` bytes, already in the caller's buffer), in pieces of
    /// `size`. False: one is in flight, it does not fit, or the update is over.
    pub fn begin(&mut self, len: usize, size: usize, now_us: i64) -> bool {
        if size == 0 || len > max_message(size) || matches!(self.state, OutState::Sending | OutState::Unreachable) || self.queued {
            return false;
        }
        self.seq = self.seq.wrapping_add(1) % READY;
        self.len = len;
        self.size = size;
        self.next = 0;
        self.sent_all_us = None;
        self.tries = 0;
        self.reply_len = 0;
        self.rx.reset();
        self.last_us = now_us;
        self.stats.messages += 1;
        if self.state == OutState::Arming {
            self.queued = true;
        } else {
            self.state = OutState::Sending;
        }
        true
    }

    /// The loader's reply to the last message, once it came.
    pub fn reply(&self) -> Option<&[u8]> {
        (self.state == OutState::Done).then(|| &self.reply[..self.reply_len])
    }

    /// The next piece to send (into `out`), if one is due. Call [`Out::sent`] once the mesh
    /// took it; until then the same piece comes again.
    pub fn piece(&self, msg: &[u8], out: &mut [u8]) -> Option<usize> {
        if self.state != OutState::Sending || self.sent_all_us.is_some() {
            return None;
        }
        Piece::write(T_SEG, self.tag, self.seq, &msg[..self.len], self.size, self.next, out)
    }

    pub fn sent(&mut self, now_us: i64) {
        self.stats.pieces += 1;
        self.next += 1;
        if self.next >= self.len.div_ceil(self.size).max(1) {
            self.sent_all_us = Some(now_us);
        }
    }

    /// Timers: the relay command again, a message again, or the end. Call every pass.
    pub fn tick(&mut self, now_us: i64) -> Option<OutAction> {
        match self.state {
            OutState::Arming if now_us - self.since_us >= ARM_US => {
                self.state = OutState::Unreachable;
                self.queued = false;
                None
            }
            OutState::Arming if now_us - self.armed_us >= REARM_US => {
                self.armed_us = now_us;
                self.stats.rearms += 1;
                Some(OutAction::Rearm)
            }
            OutState::Sending => {
                if self.sent_all_us.is_some_and(|t| now_us - t >= RESEND_US) {
                    self.tries += 1;
                    if self.tries >= TRIES {
                        self.state = OutState::Failed;
                    } else {
                        self.stats.resends += 1;
                        self.next = 0;
                        self.sent_all_us = None;
                        if let (false, Some(mac)) = (self.answered, self.relay_mac) {
                            self.stats.handoffs += 1;
                            return Some(OutAction::Handoff(mac));
                        }
                    }
                }
                None
            }
            _ => None,
        }
    }

    /// A `T_BACK` packet from `origin`.
    pub fn on_back(&mut self, origin: NodeId, body: &[u8]) -> Option<OutAction> {
        let p = Piece::parse(body).filter(|p| p.kind == T_BACK && p.tag == self.tag && origin == self.relay)?;
        if p.seq == READY {
            if self.state != OutState::Arming || p.bytes.len() < 7 {
                return None;
            }
            if p.bytes[0] != 1 {
                self.state = OutState::Unreachable;
                self.queued = false;
                return None;
            }
            let mut mac = [0u8; 6];
            mac.copy_from_slice(&p.bytes[1..7]);
            self.relay_mac = Some(mac);
            self.state = if self.queued { OutState::Sending } else { OutState::Idle };
            self.queued = false;
            self.stats.handoffs += 1;
            return Some(OutAction::Handoff(mac));
        }
        if self.state != OutState::Sending || p.seq != self.seq {
            return None;
        }
        if let Got::Whole { len, .. } = self.rx.on_piece(&p, &mut self.reply) {
            self.reply_len = len;
            self.answered = true;
            self.state = OutState::Done;
            self.sent_all_us = None;
        }
        None
    }
}

/// The relay's end: which gateway and session it serves, and the message it is putting
/// together for its proxy.
#[derive(Clone, Copy, Debug)]
pub struct In {
    pub gateway: NodeId,
    pub target: NodeId,
    pub tag: u32,
    rx: Reassembly,
    /// The message handed to the proxy (whose reply goes back with this seq), its length.
    pub handed: Option<u16>,
    handed_len: usize,
    /// The reply for `handed` went back (so a repeat of its pieces sends it again).
    pub replied: bool,
}

impl In {
    pub fn new(gateway: NodeId, target: NodeId, tag: u32) -> In {
        In { gateway, target, tag, rx: Reassembly::default(), handed: None, handed_len: 0, replied: false }
    }

    /// A `T_SEG` packet from `origin`, into the proxy's message buffer `buf`. `proxy_busy`:
    /// the proxy is still sending the last message (its buffer must not change);
    /// `proxy_failed`: it gave up on it.
    pub fn on_seg(&mut self, origin: NodeId, body: &[u8], buf: &mut [u8], proxy_busy: bool, proxy_failed: bool) -> Got {
        let Some(p) = Piece::parse(body).filter(|p| p.kind == T_SEG && p.tag == self.tag && origin == self.gateway) else {
            return Got::Nothing;
        };
        if self.handed == Some(p.seq) {
            if proxy_failed {
                return Got::Resend { seq: p.seq, len: self.handed_len };
            }
            return Got::Again { seq: p.seq };
        }
        if proxy_busy {
            return Got::Nothing; // the gateway sends it again once the reply came
        }
        let g = self.rx.on_piece(&p, buf);
        if let Got::Whole { seq, len } = g {
            self.handed = Some(seq);
            self.handed_len = len;
            self.replied = false;
        }
        g
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SIZE: usize = 180;

    fn msg(len: usize, k: u8) -> Vec<u8> {
        (0..len).map(|j| (j as u8).wrapping_mul(7).wrapping_add(k)).collect()
    }

    #[test]
    fn pieces_round_trip_and_bad_ones_are_refused() {
        let m = msg(4136, 1);
        let mut out = [0u8; 256];
        let mut buf = vec![0u8; 6000];
        let mut r = Reassembly::default();
        let n = m.len().div_ceil(SIZE);
        // Out of order, one duplicated.
        let mut order: Vec<usize> = (0..n).rev().collect();
        order.insert(3, 5);
        let mut whole = None;
        for i in order {
            let k = Piece::write(T_SEG, 9, 1, &m, SIZE, i, &mut out).unwrap();
            let p = Piece::parse(&out[..k]).unwrap();
            if let Got::Whole { len, .. } = r.on_piece(&p, &mut buf) {
                whole = Some(len);
            }
        }
        assert_eq!(whole, Some(m.len()));
        assert_eq!(&buf[..m.len()], &m[..]);
        // A piece again is "again", not a new message.
        let k = Piece::write(T_SEG, 9, 1, &m, SIZE, 0, &mut out).unwrap();
        assert_eq!(r.on_piece(&Piece::parse(&out[..k]).unwrap(), &mut buf), Got::Again { seq: 1 });
        // Truncated, a wrong kind, an index past the end.
        assert!(Piece::parse(&out[..k - 1]).is_none());
        out[0] = b'x';
        assert!(Piece::parse(&out[..k]).is_none());
        out[0] = T_SEG;
        out[7] = out[8];
        assert!(Piece::parse(&out[..k]).is_none());
        // Too long for 64 pieces of this size.
        assert!(Piece::write(T_SEG, 9, 1, &msg(SIZE * 64 + 1, 0), SIZE, 0, &mut out).is_none());
        // An empty message is one empty piece.
        let k = Piece::write(T_BACK, 9, 2, &[], SIZE, 0, &mut out).unwrap();
        assert_eq!(Piece::parse(&out[..k]).unwrap().bytes, &[] as &[u8]);
    }

    /// Gateway and relay over a lossy "mesh" (pieces dropped at random, a reply lost): the
    /// relay gets every message once, in order, and the gateway every reply.
    #[test]
    fn messages_cross_a_lossy_mesh_and_replies_come_back() {
        const GW: NodeId = 1;
        const RELAY: NodeId = 2;
        let mut out = Out::new(RELAY, 3, 77, 0);
        let mut inn = In::new(GW, 3, 77);
        let mut t = 0i64;
        let mut seed = 12345u32;
        let mut lossy = |p: u32| {
            seed = seed.wrapping_mul(1_103_515_245).wrapping_add(12345);
            (seed >> 16) % 100 < p
        };
        let mut gbuf = vec![0u8; 6000];
        let mut rbuf = vec![0u8; 6000];
        let mut pkt = [0u8; 256];
        // Nothing moves before the relay is ready; a message is held meanwhile.
        let m0 = msg(120, 0);
        gbuf[..m0.len()].copy_from_slice(&m0);
        assert!(out.begin(m0.len(), SIZE, t));
        assert_eq!(out.value(), 1);
        assert!(out.piece(&gbuf, &mut pkt).is_none());
        t += REARM_US;
        assert_eq!(out.tick(t), Some(OutAction::Rearm));
        let k = write_ready(77, true, &[2, 0, 0, 0, 0, 2], &mut pkt).unwrap();
        assert_eq!(out.on_back(9, &pkt[..k]), None, "only the relay's report counts");
        assert_eq!(out.on_back(RELAY, &pkt[..k]), Some(OutAction::Handoff([2, 0, 0, 0, 0, 2])));
        assert_eq!(out.state, OutState::Sending, "the held message goes now");
        let mut got: Vec<Vec<u8>> = Vec::new();
        let msgs: Vec<Vec<u8>> = (0..6).map(|k| msg(if k == 0 { 120 } else { 4136 }, k as u8)).collect();
        let mut lost_reply = true;
        for (k, m) in msgs.iter().enumerate() {
            if k > 0 {
                gbuf[..m.len()].copy_from_slice(m);
                assert!(out.begin(m.len(), SIZE, t));
                assert!(!out.begin(m.len(), SIZE, t), "one at a time");
            }
            while out.state != OutState::Done {
                t += 20_000;
                assert!(t < 600_000_000, "stuck at message {k}");
                out.tick(t);
                assert_ne!(out.state, OutState::Failed);
                let Some(n) = out.piece(&gbuf, &mut pkt) else { continue };
                out.sent(t);
                if lossy(15) {
                    continue;
                }
                let body = pkt[..n].to_vec();
                match inn.on_seg(GW, &body, &mut rbuf, false, false) {
                    Got::Whole { seq, len } => {
                        got.push(rbuf[..len].to_vec());
                        // The proxy's reply (the loader's ota_status), back in one piece.
                        let reply = [0xA0, seq as u8, k as u8];
                        let mut b = [0u8; 256];
                        let n = Piece::write(T_BACK, 77, seq, &reply, SIZE, 0, &mut b).unwrap();
                        if k == 2 && std::mem::take(&mut lost_reply) {
                            continue; // lost: the gateway's resend brings "again"
                        }
                        out.on_back(RELAY, &b[..n]);
                    }
                    Got::Again { seq } => {
                        let reply = [0xA0, seq as u8, k as u8];
                        let mut b = [0u8; 256];
                        let n = Piece::write(T_BACK, 77, seq, &reply, SIZE, 0, &mut b).unwrap();
                        out.on_back(RELAY, &b[..n]);
                    }
                    _ => {}
                }
            }
            assert_eq!(out.reply().unwrap()[2], k as u8);
        }
        assert_eq!(got, msgs, "each message once, whole, in order");
        assert!(out.stats.resends >= 1, "the lost reply cost a resend: {:?}", out.stats);
    }

    #[test]
    fn a_relay_that_does_not_hear_the_target_or_never_answers_is_unreachable() {
        let mut out = Out::new(2, 3, 5, 0);
        let mut pkt = [0u8; 64];
        let k = write_ready(5, false, &[0; 6], &mut pkt).unwrap();
        out.on_back(2, &pkt[..k]);
        assert_eq!((out.state, out.value()), (OutState::Unreachable, 4));
        assert!(!out.begin(10, SIZE, 0));
        let mut out = Out::new(2, 3, 5, 0);
        let mut t = 0;
        let mut rearms = 0;
        while out.state == OutState::Arming {
            t += 100_000;
            if out.tick(t) == Some(OutAction::Rearm) {
                rearms += 1;
            }
        }
        assert_eq!((out.state, t >= ARM_US, rearms), (OutState::Unreachable, true, 3));
    }

    #[test]
    fn a_message_with_no_reply_is_sent_again_then_fails() {
        let mut out = Out::new(2, 3, 5, 0);
        let mut pkt = [0u8; 256];
        let k = write_ready(5, true, &[1; 6], &mut pkt).unwrap();
        out.on_back(2, &pkt[..k]);
        let m = msg(400, 0);
        assert!(out.begin(m.len(), SIZE, 0));
        let mut t = 0;
        let mut sends = 0;
        while out.state == OutState::Sending {
            t += 50_000;
            out.tick(t);
            if out.piece(&m, &mut pkt).is_some() {
                out.sent(t);
                sends += 1;
            }
        }
        assert_eq!(out.state, OutState::Failed);
        assert_eq!(sends, 3 * TRIES as usize, "every try sent the whole message");
        assert_eq!(out.stats.handoffs, TRIES as u32, "the loader never answered: the handoff went with every try");
        // The relay refuses pieces while its proxy still sends, and its reply's seq is kept.
        let mut inn = In::new(1, 3, 5);
        let mut buf = vec![0u8; 600];
        let n = Piece::write(T_SEG, 5, 7, &m, SIZE, 0, &mut pkt).unwrap();
        assert_eq!(inn.on_seg(1, &pkt[..n], &mut buf, true, false), Got::Nothing);
        assert_eq!(inn.on_seg(4, &pkt[..n], &mut buf, false, false), Got::Nothing, "not from the gateway");
        // Whole; then its pieces again: "again" while the proxy is fine, "resend" once it
        // gave up (the loader never answered), with the length still in the buffer.
        let mut got = Got::Nothing;
        for i in 0..m.len().div_ceil(SIZE) {
            let n = Piece::write(T_SEG, 5, 7, &m, SIZE, i, &mut pkt).unwrap();
            got = inn.on_seg(1, &pkt[..n], &mut buf, false, false);
        }
        assert_eq!(got, Got::Whole { seq: 7, len: m.len() });
        let n = Piece::write(T_SEG, 5, 7, &m, SIZE, 0, &mut pkt).unwrap();
        assert_eq!(inn.on_seg(1, &pkt[..n], &mut buf, false, false), Got::Again { seq: 7 });
        assert_eq!(inn.on_seg(1, &pkt[..n], &mut buf, false, true), Got::Resend { seq: 7, len: m.len() });
    }
}
