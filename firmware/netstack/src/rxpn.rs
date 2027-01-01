//! CCMP packet numbers on the receive side (802.11 §12.5.3.4.4): a frame counts
//! once.
//!
//! The number is looked at before the frame is decrypted (an old frame costs no AES,
//! and the caller tries a frame at several lengths) and noted once its MIC is
//! right. The counters belong to a key: a new key starts them
//! again, the same key installed a second time does not.
//!
//! Pairwise: one counter per traffic class. The lamp's association request says it does WMM,
//! so the access point numbers all its frames in one row but sends the classes' queues in
//! any order. Within a class the order holds: the lamp takes no block-ack agreement (no
//! aggregates), and a retry on the air repeats the number, which must not count twice.
//!
//! Group: one counter with a window below it, started from the Key RSC the access point sends
//! with the key (the last number it used). Some access points send a wrong one, and a start
//! that is too high would leave the lamp without broadcasts: no address, no ARP. Two
//! ways out of that:
//!  - Bytes in the wrong order are recognised as wpa_supplicant does it (wpa_rsc_relaxation,
//!    on by default there), and the count starts at 0.
//!  - As long as no group frame was ever good under the key, a frame that carries the lamp's
//!    open DHCP request number ([`about_our_request`]: the answer, or the request itself as the
//!    access point relays it) was sent after that number was drawn. Its packet number is the
//!    access point's real count, and the counter goes on from there.

/// A packet number as it compares: big-endian.
type Pn = [u8; 6];

/// The CCMP header's packet number. `ch`: the 8 bytes after the MAC header.
fn pn_of(ch: &[u8]) -> Pn {
    [ch[7], ch[6], ch[5], ch[4], ch[1], ch[0]]
}

/// Where the CCMP header starts and the traffic class, or None for a frame too short.
fn place(frame: &[u8]) -> Option<(usize, usize)> {
    let qos = *frame.first()? & 0x80 != 0;
    let at = if qos { 26 } else { 24 };
    // A frame without a class counts as class 0. 8..15 don't come from a WMM queue; they share.
    let tid = if qos { *frame.get(24)? as usize & 7 } else { 0 };
    (frame.len() >= at + 8).then_some((at, tid))
}

/// The pairwise key's counters.
#[derive(Clone, Copy)]
pub struct PairPn([Pn; 8]);

impl PairPn {
    pub const NEW: PairPn = PairPn([[0; 6]; 8]);

    pub fn fresh(&self, frame: &[u8]) -> bool {
        place(frame).is_some_and(|(at, tid)| pn_of(&frame[at..]) > self.0[tid])
    }

    /// `frame`'s MIC was right.
    pub fn note(&mut self, frame: &[u8]) {
        if let Some((at, tid)) = place(frame) {
            self.0[tid] = pn_of(&frame[at..]);
        }
    }
}

/// A group key's counter.
#[derive(Clone, Copy)]
pub struct GroupPn {
    high: Pn,
    /// Bit i: `high - 1 - i` was seen.
    seen: u32,
    /// Group frames refused before any was good, their MIC being right. `HEARD`: one was good.
    refused: u8,
}

const HEARD: u8 = 0xff;

impl GroupPn {
    pub const NEW: GroupPn = GroupPn { high: [0; 6], seen: !0, refused: 0 };

    /// `rsc`: the Key RSC field (little-endian). Nothing up to it is taken.
    pub fn after(rsc: &[u8]) -> GroupPn {
        let mut high = [0; 6];
        let swapped = (rsc[5] != 0 && rsc[0] == 0) || rsc[6] != 0 || rsc[7] != 0;
        if !swapped {
            for (h, r) in high.iter_mut().rev().zip(rsc) {
                *h = *r;
            }
        }
        GroupPn { high, ..GroupPn::NEW }
    }

    /// No group frame was good under this key yet: the start value may be wrong.
    pub fn unheard(&self) -> bool {
        self.refused != HEARD
    }

    /// Frames with a right MIC refused so far, while [`GroupPn::unheard`].
    pub fn refused(&self) -> u8 {
        if self.unheard() { self.refused } else { 0 }
    }

    /// An old-looking frame had a right MIC. `ours`: it is about our open request, so its
    /// number is the real count. True if the frame is to be taken.
    pub fn old_but(&mut self, frame: &[u8], ours: bool) -> bool {
        if !self.unheard() {
            return false;
        }
        match place(frame) {
            Some((at, _)) if ours => *self = GroupPn { high: pn_of(&frame[at..]), seen: !0, refused: HEARD },
            _ => self.refused = (self.refused + 1).min(HEARD - 1),
        }
        ours
    }

    fn num(p: &Pn) -> u64 {
        p.iter().fold(0, |n, b| n << 8 | *b as u64)
    }

    pub fn fresh(&self, frame: &[u8]) -> bool {
        let Some((at, _)) = place(frame) else { return false };
        let (pn, high) = (Self::num(&pn_of(&frame[at..])), Self::num(&self.high));
        pn > high || (pn < high && high - pn <= 32 && self.seen >> (high - pn - 1) & 1 == 0)
    }

    pub fn note(&mut self, frame: &[u8]) {
        let Some((at, _)) = place(frame) else { return };
        let p = pn_of(&frame[at..]);
        let (pn, high) = (Self::num(&p), Self::num(&self.high));
        self.refused = HEARD;
        if pn > high {
            let up = pn - high;
            // The old high is bit up-1 below the new one.
            self.seen = if up > 32 { 0 } else { ((self.seen as u64) << up | 1 << (up - 1)) as u32 };
            self.high = p;
        } else if pn < high && high - pn <= 32 {
            self.seen |= 1 << (high - pn - 1);
        }
    }
}

/// Whether a decrypted payload (LLC/SNAP on) is DHCP with our request number and our address,
/// from either side. 0 is no number.
pub fn about_our_request(p: &[u8], xid: u32, mac: &[u8; 6]) -> bool {
    let ip = match p.get(8..) {
        Some(ip) if p[6..8] == [8, 0] && ip.len() > 20 && ip[0] >> 4 == 4 && ip[9] == 17 => ip,
        _ => return false,
    };
    let Some(udp) = ip.get((ip[0] & 15) as usize * 4..) else { return false };
    xid != 0
        && udp.len() >= 8 + 240
        && (udp[..4] == [0, 67, 0, 68] || udp[..4] == [0, 68, 0, 67])
        && udp[12..16] == xid.to_be_bytes()
        && udp[36..42] == *mac
        && udp[8 + 236..8 + 240] == [0x63, 0x82, 0x53, 0x63]
}
