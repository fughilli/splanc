//! What follows SAE: the 4-way handshake with SAE's key derivation (AKM 8, IEEE 802.11-2020
//! 12.7), the link's keys, and management frame protection (11.13, 12.5.4). A forged
//! "goodbye" is answered with a question to the AP (SA Query), not by leaving.

use crate::{kdf, Mac, Prims};
use ledmapper_netstack::ccmp::{Aes128, ccm_open, ccm_seal, ccmp_decap, ccmp_encap_in_place, AesUnwrap};
use ledmapper_netstack::wpa::KeyUnwrap;

const MIC: u16 = 0x0100;
const SECURE: u16 = 0x0200;
const ACK: u16 = 0x0080;
const INSTALL: u16 = 0x0040;
const PAIRWISE: u16 = 0x0008;
const ENCRYPTED: u16 = 0x1000;
const REQUEST_OR_ERROR: u16 = 0x0c00;

const KEY_FRAME: usize = 99; // 802.1X header and key descriptor, without key data
const MIC_AT: usize = 81;
/// The key frame's receive sequence counter: the group key's last packet number.
const RSC_AT: usize = 65;
/// The longest reply: message 2 with both elements.
pub const REPLY_MAX: usize = KEY_FRAME + crate::rsn::STA_ELEMENTS_MAX;
/// The longest key data taken from the AP.
const KEY_DATA_MAX: usize = 256;

const DEAUTH: u8 = 0xc0;
const DISASSOC: u8 = 0xa0;
const ACTION: u8 = 0xd0;
const SA_QUERY: u8 = 8;
const HDR: usize = 24;
/// The longest protected management frame body read: a reason or an SA Query, with room.
const BODY_MAX: usize = 64;
/// The longest frame [`Link::on_mgmt`] and [`Link::tick`] write.
pub const MGMT_MAX: usize = HDR + 8 + 4 + 8;

/// An SA Query is repeated this often, and unanswered this long the link is dead.
const QUERY_EVERY_MS: u32 = 200;
const QUERY_GIVE_UP_MS: u32 = 1_000;

/// AES-CMAC (RFC 4493) over the concatenation of `parts`.
pub fn cmac(key: &[u8; 16], parts: &[&[u8]]) -> [u8; 16] {
    let double = |b: [u8; 16]| {
        let v = u128::from_be_bytes(b);
        ((v << 1) ^ ((v >> 127) * 0x87)).to_be_bytes()
    };
    let aes = Aes128::new(key);
    let mut x = [0u8; 16];
    let mut n = 0;
    for &b in parts.iter().copied().flatten() {
        if n == 16 {
            aes.encrypt_block(&mut x);
            n = 0;
        }
        x[n] ^= b;
        n += 1;
    }
    let mut k = [0u8; 16];
    aes.encrypt_block(&mut k);
    k = double(k);
    if n < 16 {
        k = double(k);
        x[n] ^= 0x80;
    }
    for (x, k) in x.iter_mut().zip(k) {
        *x ^= k;
    }
    aes.encrypt_block(&mut x);
    x
}

fn same(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0, |d, (x, y)| d | (x ^ y)) == 0
}

/// Elements and key data encapsulations: id, body, and the whole of it.
fn elements(mut b: &[u8]) -> impl Iterator<Item = (u8, &[u8], &[u8])> {
    core::iter::from_fn(move || {
        let &[id, len, ..] = b else { return None };
        let e = b.get(..2 + len as usize)?;
        b = &b[e.len()..];
        Some((id, &e[2..], e))
    })
}

/// A digest of the security elements (RSN, RSNX) among `ies`: the beacon's must equal
/// message 3's, or somebody changed the beacon to weaken the join.
pub fn elements_digest<P: Prims>(ies: &[u8]) -> [u8; 32] {
    let first = |want| elements(ies).find(|e| e.0 == want).map_or(&[][..], |e| e.2);
    P::sha256(&[first(48), first(244)])
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Step {
    Ignored,
    /// Send this many bytes of the reply.
    Send(usize),
    /// Message 4 is in the reply, the keys are in: the link is up once it is sent.
    Up(usize),
    /// The AP proved the password but its beacon said something else: leave.
    Downgraded,
}

/// What a management frame, or the time that passed, asks for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Act {
    None,
    /// Send this many bytes of `out`, a whole frame but for its sequence number.
    Send(usize),
    /// The AP ended the link (its reason), or is gone (0).
    Drop(u16),
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum State {
    Start,
    /// Message 1 came: there is a pairwise key to check message 3 with.
    Keyed,
    Up,
}

#[derive(Clone, Copy, Default)]
struct Igtk {
    key: [u8; 16],
    id: u16,
    /// The last packet number taken.
    pn: u64,
}

/// The packet numbers taken under one key: each once, and none more than 63 behind the
/// newest, so that frames the AP sent out of order still count.
#[derive(Clone, Copy)]
struct Window {
    top: u64,
    /// Bit n: `top - n` was taken.
    seen: u64,
}

impl Window {
    /// Everything up to `top` counts as taken.
    const fn after(top: u64) -> Window {
        Window { top, seen: u64::MAX }
    }

    fn take(&mut self, pn: u64) -> bool {
        if pn > self.top {
            self.seen = self.seen.checked_shl((pn - self.top).min(64) as u32).unwrap_or(0) | 1;
            self.top = pn;
            return true;
        }
        let bit = 1u64.checked_shl((self.top - pn).min(64) as u32).unwrap_or(0);
        let new = bit != 0 && self.seen & bit == 0;
        self.seen |= bit;
        new
    }
}

/// The link after SAE. Holds keys: allocate it for the link's life, and wipe it after.
pub struct Link {
    pmk: [u8; 32],
    ap: Mac,
    own: Mac,
    snonce: [u8; 32],
    anonce: [u8; 32],
    elements: [u8; crate::rsn::STA_ELEMENTS_MAX],
    elements_len: u8,
    ap_elements: [u8; 32],
    mfp: bool,
    state: State,
    /// KCK, KEK, TK.
    ptk: [u8; 48],
    gtk: [u8; 16],
    /// Data frames received: one window per traffic class, which the AP may send in any
    /// order, and one for the group key.
    rx: [Window; 8],
    group_rx: Window,
    igtk: [Option<Igtk>; 2],
    /// The last key replay counter taken from the AP.
    replay: Option<u64>,
    tx_pn: u64,
    mgmt_pn: u64,
    query: Option<Query>,
    query_next_ms: Option<u32>,
    query_id: u16,
}

#[derive(Clone, Copy)]
struct Query {
    start_ms: u32,
    sent_ms: u32,
}

impl Link {
    /// `elements`: what the Association Request carried ([`crate::rsn::sta_elements`]);
    /// `ap_elements`: [`elements_digest`] of the beacon's; `mfp`: both sides protect
    /// management frames.
    pub fn new(pmk: &[u8; 32], ap: Mac, own: Mac, snonce: [u8; 32], elements: &[u8], ap_elements: [u8; 32], mfp: bool) -> Link {
        let mut e = [0; crate::rsn::STA_ELEMENTS_MAX];
        let n = elements.len().min(e.len());
        e[..n].copy_from_slice(&elements[..n]);
        Link {
            pmk: *pmk,
            ap,
            own,
            snonce,
            anonce: [0; 32],
            elements: e,
            elements_len: n as u8,
            ap_elements,
            mfp,
            state: State::Start,
            ptk: [0; 48],
            gtk: [0; 16],
            rx: [Window::after(0); 8],
            group_rx: Window::after(0),
            igtk: [None; 2],
            replay: None,
            tx_pn: 1,
            mgmt_pn: 0,
            query: None,
            query_next_ms: None,
            query_id: u16::from_le_bytes([snonce[0], snonce[1]]),
        }
    }

    pub fn is_up(&self) -> bool {
        self.state == State::Up
    }

    /// Whether management frames are protected: then [`Link::on_mgmt`] decides about
    /// goodbyes, and ours goes through [`Link::goodbye`].
    pub fn protects_mgmt(&self) -> bool {
        self.mfp && self.is_up()
    }

    /// The pairwise data key, for the hardware.
    pub fn tk(&self) -> [u8; 16] {
        self.key(2)
    }

    fn key(&self, i: usize) -> [u8; 16] {
        let mut k = [0; 16];
        k.copy_from_slice(&self.ptk[16 * i..16 * i + 16]);
        k
    }

    /// The pairwise key for `anonce` (12.7.1.3).
    fn derive<P: Prims>(&mut self, anonce: &[u8]) {
        self.anonce.copy_from_slice(anonce);
        let mut c = [0u8; 76];
        let (a, b) = if self.ap < self.own { (&self.ap, &self.own) } else { (&self.own, &self.ap) };
        c[..6].copy_from_slice(a);
        c[6..12].copy_from_slice(b);
        let (a, b) = if self.anonce < self.snonce { (&self.anonce, &self.snonce) } else { (&self.snonce, &self.anonce) };
        c[12..44].copy_from_slice(a);
        c[44..].copy_from_slice(b);
        kdf::<P>(&self.pmk, b"Pairwise key expansion", &c, &mut self.ptk);
    }

    fn mic_ok(&self, f: &[u8]) -> bool {
        same(&cmac(&self.key(0), &[&f[..MIC_AT], &[0; 16], &f[MIC_AT + 16..]]), &f[MIC_AT..MIC_AT + 16])
    }

    fn reply(&self, info: u16, replay: u64, nonce: &[u8; 32], data: &[u8], out: &mut [u8; REPLY_MAX]) -> usize {
        let n = KEY_FRAME + data.len();
        out.fill(0);
        out[..2].copy_from_slice(&[2, 3]);
        out[2..4].copy_from_slice(&((n - 4) as u16).to_be_bytes());
        out[4] = 2;
        out[5..7].copy_from_slice(&info.to_be_bytes());
        out[9..17].copy_from_slice(&replay.to_be_bytes());
        out[17..49].copy_from_slice(nonce);
        out[97..99].copy_from_slice(&(data.len() as u16).to_be_bytes());
        out[KEY_FRAME..n].copy_from_slice(data);
        let mic = cmac(&self.key(0), &[&out[..n]]);
        out[MIC_AT..MIC_AT + 16].copy_from_slice(&mic);
        n
    }

    /// A received EAPOL frame, from its 802.1X header; bytes after the frame are allowed (the
    /// receive hardware pads). On a link that is up it must have come encrypted, or be the AP
    /// repeating message 3 in clear.
    pub fn on_eapol<P: Prims>(&mut self, f: &[u8], out: &mut [u8; REPLY_MAX]) -> Step {
        self.eapol::<P>(f, out).unwrap_or(Step::Ignored)
    }

    fn eapol<P: Prims>(&mut self, f: &[u8], out: &mut [u8; REPLY_MAX]) -> Option<Step> {
        let len = 4 + u16::from_be_bytes([*f.get(2)?, *f.get(3)?]) as usize;
        let f = f.get(..len)?;
        if len < KEY_FRAME || f[1] != 3 || f[4] != 2 {
            return None;
        }
        let info = u16::from_be_bytes([f[5], f[6]]);
        let mut r = [0; 8];
        r.copy_from_slice(&f[9..17]);
        let replay = u64::from_be_bytes(r);
        let nonce = &f[17..49];
        let data = f.get(KEY_FRAME..KEY_FRAME + u16::from_be_bytes([f[97], f[98]]) as usize)?;
        // Descriptor version 0: the AKM names the algorithms.
        if info & 7 != 0 || info & ACK == 0 || info & REQUEST_OR_ERROR != 0 || self.replay.is_some_and(|l| replay <= l) {
            return None;
        }
        if info & MIC == 0 {
            // Message 1. It has no proof, so it moves nothing but the key it proposes, and its
            // counter isn't taken; a link that is up keeps its keys.
            if info & PAIRWISE == 0 || self.state == State::Up {
                return None;
            }
            self.derive::<P>(nonce);
            self.state = State::Keyed;
            let e = self.elements;
            return Some(Step::Send(self.reply(PAIRWISE | MIC, replay, &self.snonce, &e[..self.elements_len as usize], out)));
        }
        if self.state == State::Start || !self.mic_ok(f) {
            return None;
        }
        let pairwise = info & PAIRWISE != 0;
        if pairwise && (info & INSTALL == 0 || !same(nonce, &self.anonce)) || !pairwise && self.state != State::Up {
            return None;
        }
        if pairwise && self.state == State::Up {
            // Message 3 again: our message 4 was lost. The keys stay (KRACK).
            self.replay = Some(replay);
            return Some(Step::Send(self.reply(PAIRWISE | MIC | SECURE, replay, &[0; 32], &[], out)));
        }
        if info & ENCRYPTED == 0 {
            return None;
        }
        let mut kd = [0u8; KEY_DATA_MAX];
        let n = AesUnwrap.aes_unwrap(&self.key(1), data, &mut kd).ok()?;
        let kd = &kd[..n];
        if pairwise && elements_digest::<P>(kd) != self.ap_elements {
            return Some(Step::Downgraded);
        }
        let kde = |kind: u8, len: usize| {
            elements(kd).filter(|e| e.0 == 0xdd && e.1.len() == 4 + len && e.1[..4] == [0, 0x0f, 0xac, kind]).map(|e| &e.1[4..]).next()
        };
        let gtk = kde(1, 18)?;
        let igtk = kde(9, 24);
        if self.mfp && pairwise && igtk.is_none() {
            return None;
        }
        if pairwise || self.gtk != gtk[2..] {
            self.gtk.copy_from_slice(&gtk[2..]);
            self.group_rx = Window::after(le48(&f[RSC_AT..]));
        }
        if let Some(k) = igtk {
            self.install_igtk(k);
        }
        self.replay = Some(replay);
        if pairwise {
            self.state = State::Up;
            return Some(Step::Up(self.reply(PAIRWISE | MIC | SECURE, replay, &[0; 32], &[], out)));
        }
        Some(Step::Send(self.reply(MIC | SECURE, replay, &[0; 32], &[], out)))
    }

    /// The IGTK KDE's body: key id, packet number, key. The same key again keeps the number
    /// it has reached.
    fn install_igtk(&mut self, k: &[u8]) {
        let id = u16::from_le_bytes([k[0], k[1]]);
        if id != 4 && id != 5 {
            return;
        }
        let slot = &mut self.igtk[id as usize - 4];
        let mut new = Igtk { key: [0; 16], id, pn: le48(&k[2..8]) };
        new.key.copy_from_slice(&k[8..]);
        if !slot.is_some_and(|o| o.key == new.key) {
            *slot = Some(new);
        }
    }

    fn take_pn(&mut self) -> u64 {
        self.tx_pn += 1;
        self.tx_pn - 1
    }

    /// Protect a data frame in place (`ccmp_encap_in_place`). 0 before the link is up, or if
    /// it doesn't fit.
    pub fn seal_data(&mut self, hdr: &[u8], frame: &mut [u8], len: usize) -> usize {
        if !self.is_up() {
            return 0;
        }
        let pn = self.take_pn();
        ccmp_encap_in_place(hdr, &self.key(2), pn, 0, frame, len)
    }

    /// Open a protected data frame into `out`, which must hold the frame. A frame that was
    /// already taken is refused.
    pub fn open_data(&mut self, frame: &[u8], out: &mut [u8]) -> Option<usize> {
        if !self.is_up() || frame.len() < HDR || out.len() < frame.len() {
            return None;
        }
        let group = frame[4] & 1 != 0;
        let key = if group { self.gtk } else { self.key(2) };
        let (n, pn) = ccmp_decap(frame, &key, out)?;
        // The traffic class of a QoS frame, which its code covers.
        let class = if frame[0] & 0x80 != 0 { frame[24] as usize & 7 } else { 0 };
        let w = if group { &mut self.group_rx } else { &mut self.rx[class] };
        w.take(pn).then_some(n)
    }

    /// A protected management frame to the AP. Its sequence number is the sender's to fill in.
    fn seal_mgmt(&mut self, fc0: u8, body: &[u8], out: &mut [u8; MGMT_MAX]) -> usize {
        out.fill(0);
        out[0] = fc0;
        out[1] = 0x40;
        out[4..10].copy_from_slice(&self.ap);
        out[10..16].copy_from_slice(&self.own);
        out[16..22].copy_from_slice(&self.ap);
        let pn = self.take_pn();
        let p = pn.to_le_bytes();
        out[24..32].copy_from_slice(&[p[0], p[1], 0, 0x20, p[2], p[3], p[4], p[5]]);
        out[32..32 + body.len()].copy_from_slice(body);
        let (nonce, aad) = mgmt_nonce_aad(out, pn);
        32 + ccm_seal::<8>(&self.key(2), &nonce, &aad, &mut out[32..], body.len())
    }

    /// Our own goodbye, which the AP only believes protected.
    pub fn goodbye(&mut self, reason: u16, out: &mut [u8; MGMT_MAX]) -> usize {
        self.seal_mgmt(DEAUTH, &reason.to_le_bytes(), out)
    }

    /// The body of a protected unicast management frame.
    fn open_mgmt(&mut self, f: &[u8], out: &mut [u8; BODY_MAX]) -> Option<usize> {
        // The receive hardware may leave up to 4 bytes after the frame.
        for trim in 0..=4 {
            let Some(f) = f.get(..f.len() - trim).filter(|f| f.len() >= HDR + 8 + 8) else { break };
            let pn = u64::from(u16::from_le_bytes([f[24], f[25]])) | u64::from(u32::from_le_bytes([f[28], f[29], f[30], f[31]])) << 16;
            let b = &f[32..];
            if f[27] != 0x20 || pn <= self.mgmt_pn || b.len() > BODY_MAX {
                continue;
            }
            out[..b.len()].copy_from_slice(b);
            let (nonce, aad) = mgmt_nonce_aad(f, pn);
            if let Some(n) = ccm_open::<8>(&self.key(2), &nonce, &aad, out, b.len()) {
                self.mgmt_pn = pn;
                return Some(n);
            }
        }
        None
    }

    /// Whether a group-addressed management frame carries the AP's integrity code (BIP).
    fn group_ok(&mut self, f: &[u8]) -> bool {
        for trim in 0..=4 {
            let Some(f) = f.get(..f.len() - trim).filter(|f| f.len() >= HDR + 18) else { break };
            let (body, m) = f[HDR..].split_at(f.len() - HDR - 18);
            if m[..2] != [76, 16] {
                continue;
            }
            let id = u16::from_le_bytes([m[2], m[3]]);
            let pn = le48(&m[4..10]);
            let Some(k) = self.igtk.iter_mut().flatten().find(|k| k.id == id) else { continue };
            let fc = [f[0], f[1] & !0x38];
            if pn > k.pn && same(&cmac(&k.key, &[&fc, &f[4..22], body, &m[..10], &[0; 8]])[..8], &m[10..]) {
                k.pn = pn;
                return true;
            }
        }
        false
    }

    /// A deauthentication, disassociation or action frame from our AP, on a link that
    /// [`Link::protects_mgmt`].
    pub fn on_mgmt(&mut self, now_ms: u32, f: &[u8], out: &mut [u8; MGMT_MAX]) -> Act {
        if !self.protects_mgmt() || f.len() < HDR + 2 {
            return Act::None;
        }
        let goodbye = f[0] == DEAUTH || f[0] == DISASSOC;
        if f[4] & 1 != 0 {
            let reason = u16::from_le_bytes([f[24], f[25]]);
            return if goodbye && self.group_ok(f) { Act::Drop(reason) } else { Act::None };
        }
        if f[1] & 0x40 == 0 {
            // Anyone can send this. It may still be true (an AP that restarted has no keys):
            // ask, at most once a second.
            if !goodbye || self.query.is_some() || self.query_next_ms.is_some_and(|t| (now_ms.wrapping_sub(t) as i32) < 0) {
                return Act::None;
            }
            self.query_id = self.query_id.wrapping_add(1);
            self.query = Some(Query { start_ms: now_ms, sent_ms: now_ms });
            self.query_next_ms = Some(now_ms.wrapping_add(QUERY_GIVE_UP_MS));
            return self.ask(out);
        }
        let mut b = [0u8; BODY_MAX];
        let Some(n) = self.open_mgmt(f, &mut b) else { return Act::None };
        match (f[0], &b[..n]) {
            (DEAUTH | DISASSOC, &[lo, hi, ..]) => Act::Drop(u16::from_le_bytes([lo, hi])),
            (ACTION, &[SA_QUERY, 0, a, b, ..]) => Act::Send(self.seal_mgmt(ACTION, &[SA_QUERY, 1, a, b], out)),
            (ACTION, &[SA_QUERY, 1, a, b, ..]) => {
                if u16::from_le_bytes([a, b]) == self.query_id {
                    self.query = None;
                }
                Act::None
            }
            _ => Act::None,
        }
    }

    fn ask(&mut self, out: &mut [u8; MGMT_MAX]) -> Act {
        let id = self.query_id.to_le_bytes();
        Act::Send(self.seal_mgmt(ACTION, &[SA_QUERY, 0, id[0], id[1]], out))
    }

    /// Call often: repeats an open SA Query, and ends a link whose AP doesn't answer.
    pub fn tick(&mut self, now_ms: u32, out: &mut [u8; MGMT_MAX]) -> Act {
        let Some(q) = &mut self.query else { return Act::None };
        if now_ms.wrapping_sub(q.start_ms) >= QUERY_GIVE_UP_MS {
            self.query = None;
            return Act::Drop(0);
        }
        if now_ms.wrapping_sub(q.sent_ms) < QUERY_EVERY_MS {
            return Act::None;
        }
        q.sent_ms = now_ms;
        self.ask(out)
    }
}

fn le48(b: &[u8]) -> u64 {
    b[..6].iter().rev().fold(0, |v, &x| v << 8 | u64::from(x))
}

/// CCMP's nonce and additional data for a management frame (12.5.3.3): unlike a data frame's,
/// the frame type is not masked, and the nonce is marked.
fn mgmt_nonce_aad(f: &[u8], pn: u64) -> ([u8; 13], [u8; 22]) {
    let mut n = [0u8; 13];
    n[0] = 0x10;
    n[1..7].copy_from_slice(&f[10..16]);
    n[7..].copy_from_slice(&pn.to_be_bytes()[2..]);
    let mut a = [0u8; 22];
    a[0] = f[0];
    a[1] = f[1] & !0x38;
    a[2..20].copy_from_slice(&f[4..22]);
    a[20] = f[22] & 0x0f;
    (n, a)
}

#[cfg(test)]
#[path = "link_tests.rs"]
pub(crate) mod tests;
