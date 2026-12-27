//! The member-update tunnel (docs/design/mesh-discovery-invite.md §19.2): OTA messages
//! between a mesh proxy (the gateway, v1) and a member's loader in mesh-handoff mode, over
//! one-hop 802.11 unicast frames. The loader runs the unchanged OTA dispatch
//! ([`crate::wire`]) on what arrives; the image's authenticity stays with the manifest's
//! signature. This layer gives a session only its two ends can speak in:
//!
//! - every frame carries the session tag and an 8-byte HMAC-SHA256 (key K, 16 random
//!   bytes from the sealed `OtaHandoff`) over its header and payload;
//! - messages are numbered (`seq`, strictly increasing): a replayed or old frame is dropped;
//! - a message (an OTA request, up to [`MAX_MSG`] bytes) goes in up to [`MAX_FRAGS`]
//!   fragments, stop-and-wait: the receiver's reply (the loader's `ota_status`) is the ack;
//!   the sender re-sends every [`RETRY_US`] up to [`TRIES`] times. A duplicate of the last
//!   message gets the cached reply again, so a lost reply never runs a chunk twice.
//!
//! no_std, no allocation: the caller owns the message and reassembly buffers.

use crate::sha256::Sha256;

/// The SHA-256 the MIC is built on. The loader uses this crate's own ([`Sha256`]); a player
/// that already links one (the mbedtls-backed hardware SHA) passes that to [`Sender`], so its
/// image carries no second SHA-256 for the tunnel.
pub trait Hash {
    fn new() -> Self;
    fn update(&mut self, data: &[u8]);
    fn finish(self) -> [u8; 32];
}

impl Hash for Sha256 {
    fn new() -> Self {
        Sha256::new()
    }
    fn update(&mut self, data: &[u8]) {
        Sha256::update(self, data)
    }
    fn finish(self) -> [u8; 32] {
        Sha256::finish(self)
    }
}

/// Frame magic ("ST", splanc tunnel).
pub const MAGIC: [u8; 2] = *b"ST";
/// Header: magic 2, tag 4, seq 2, frag 1 (index << 4 | count), kind 1, len 2.
pub const HEADER: usize = 12;
pub const MIC: usize = 8;
/// Payload bytes per fragment (a frame stays under 1,500 B with the 802.11 header).
pub const FRAG: usize = 1400;
pub const MAX_FRAGS: usize = 15;
pub const MAX_MSG: usize = FRAG * MAX_FRAGS;
/// The largest frame [`Sender::poll`] or [`Receiver::reply`] writes.
pub const MAX_FRAME: usize = HEADER + FRAG + MIC;
/// The cached reply's limit (an `ota_status` is a few dozen bytes).
pub const MAX_REPLY: usize = 256;
pub const RETRY_US: i64 = 250_000;
pub const TRIES: u8 = 8;

const KIND_MSG: u8 = 0;
const KIND_REPLY: u8 = 1;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Session {
    pub key: [u8; 16],
    pub tag: u32,
}

/// A frame's MIC: HMAC-SHA256 over its header and payload, truncated.
pub type Mac = fn(&[u8; 16], &[u8], &[u8]) -> [u8; MIC];

/// The MIC on SHA-256 `H` (a [`Sender`] built with [`Sender::with_hash`] uses it).
pub fn hmac8<H: Hash>(key: &[u8; 16], head: &[u8], body: &[u8]) -> [u8; MIC] {
    let mut k = [0u8; 64];
    k[..16].copy_from_slice(key);
    let mut ipad = [0x36u8; 64];
    let mut opad = [0x5cu8; 64];
    for i in 0..64 {
        ipad[i] ^= k[i];
        opad[i] ^= k[i];
    }
    let mut h = H::new();
    h.update(&ipad);
    h.update(head);
    h.update(body);
    let inner = h.finish();
    let mut h = H::new();
    h.update(&opad);
    h.update(&inner);
    let full = h.finish();
    let mut out = [0u8; MIC];
    out.copy_from_slice(&full[..MIC]);
    out
}

fn ct_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// Write one frame; returns its length (0 if `out` is too small).
fn build(s: &Session, mac: Mac, seq: u16, idx: u8, count: u8, kind: u8, payload: &[u8], out: &mut [u8]) -> usize {
    let n = HEADER + payload.len() + MIC;
    if out.len() < n || payload.len() > FRAG {
        return 0;
    }
    out[0..2].copy_from_slice(&MAGIC);
    out[2..6].copy_from_slice(&s.tag.to_le_bytes());
    out[6..8].copy_from_slice(&seq.to_le_bytes());
    out[8] = idx << 4 | count;
    out[9] = kind;
    out[10..12].copy_from_slice(&(payload.len() as u16).to_le_bytes());
    out[HEADER..HEADER + payload.len()].copy_from_slice(payload);
    let mic = mac(&s.key, &out[..HEADER], payload);
    out[HEADER + payload.len()..n].copy_from_slice(&mic);
    n
}

/// A verified frame.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Parsed<'a> {
    seq: u16,
    idx: u8,
    count: u8,
    kind: u8,
    payload: &'a [u8],
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reject {
    /// Not a tunnel frame (magic, length).
    Shape,
    /// Another session's tag.
    Session,
    /// The MIC does not verify.
    Mic,
}

fn parse<'a>(s: &Session, mac: Mac, f: &'a [u8]) -> Result<Parsed<'a>, Reject> {
    if f.len() < HEADER + MIC || f[0..2] != MAGIC {
        return Err(Reject::Shape);
    }
    let len = u16::from_le_bytes([f[10], f[11]]) as usize;
    if f.len() != HEADER + len + MIC || len > FRAG {
        return Err(Reject::Shape);
    }
    if u32::from_le_bytes([f[2], f[3], f[4], f[5]]) != s.tag {
        return Err(Reject::Session);
    }
    let payload = &f[HEADER..HEADER + len];
    if !ct_eq(&mac(&s.key, &f[..HEADER], payload), &f[HEADER + len..]) {
        return Err(Reject::Mic);
    }
    let (idx, count) = (f[8] >> 4, f[8] & 0x0f);
    if count == 0 || idx >= count {
        return Err(Reject::Shape);
    }
    Ok(Parsed { seq: u16::from_le_bytes([f[6], f[7]]), idx, count, kind: f[9], payload })
}

fn frags(len: usize) -> u8 {
    len.div_ceil(FRAG).max(1) as u8
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SendState {
    Idle,
    /// Fragments still to (re)send this attempt.
    Sending,
    /// All fragments out; waiting for the reply until the retry time.
    Waiting,
    /// Replied (the reply is the last [`Sender::on_frame`]'s).
    Done,
    /// No reply after [`TRIES`] attempts.
    Failed,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct SendStats {
    pub frames: u32,
    pub retries: u32,
    pub rejected: u32,
    pub stale: u32,
}

/// The proxy's end: one message in flight.
#[derive(Clone, Copy, Debug)]
pub struct Sender {
    pub session: Session,
    mac: Mac,
    seq: u16,
    len: usize,
    next_frag: u8,
    tries: u8,
    retry_at: i64,
    pub state: SendState,
    pub stats: SendStats,
}

impl Sender {
    pub fn new(session: Session) -> Self {
        Self::with_hash::<Sha256>(session)
    }

    /// A sender whose MICs use SHA-256 `H` (a player passes its hardware one).
    pub fn with_hash<H: Hash>(session: Session) -> Self {
        Sender { session, mac: hmac8::<H>, seq: 0, len: 0, next_frag: 0, tries: 0, retry_at: 0, state: SendState::Idle, stats: SendStats::default() }
    }

    /// The sequence number of the message in flight (or last sent).
    pub fn seq(&self) -> u16 {
        self.seq
    }

    /// Start sending a `len`-byte message (the caller keeps it until Done/Failed).
    pub fn begin(&mut self, len: usize, now_us: i64) -> bool {
        if len > MAX_MSG || matches!(self.state, SendState::Sending | SendState::Waiting) || self.seq == u16::MAX {
            return false;
        }
        self.seq += 1;
        self.len = len;
        self.next_frag = 0;
        self.tries = 1;
        self.retry_at = now_us;
        self.state = SendState::Sending;
        true
    }

    /// The next frame to put on the air (one per call), if any is due. `msg` is the
    /// message given to [`begin`](Self::begin).
    pub fn poll(&mut self, now_us: i64, msg: &[u8], out: &mut [u8]) -> Option<usize> {
        if self.state == SendState::Waiting && now_us >= self.retry_at {
            if self.tries >= TRIES {
                self.state = SendState::Failed;
                return None;
            }
            self.tries += 1;
            self.stats.retries += 1;
            self.next_frag = 0;
            self.state = SendState::Sending;
        }
        if self.state != SendState::Sending {
            return None;
        }
        let count = frags(self.len);
        let i = self.next_frag as usize;
        let part = &msg[(i * FRAG).min(self.len)..((i + 1) * FRAG).min(self.len)];
        let n = build(&self.session, self.mac, self.seq, self.next_frag, count, KIND_MSG, part, out);
        self.next_frag += 1;
        if self.next_frag >= count {
            self.state = SendState::Waiting;
            self.retry_at = now_us + RETRY_US;
        }
        self.stats.frames += 1;
        (n > 0).then_some(n)
    }

    /// A frame from the receiver: the reply's payload if it answers the message in flight.
    pub fn on_frame<'a>(&mut self, f: &'a [u8]) -> Option<&'a [u8]> {
        let p = match parse(&self.session, self.mac, f) {
            Ok(p) if p.kind == KIND_REPLY => p,
            Ok(_) => return None,
            Err(_) => {
                self.stats.rejected += 1;
                return None;
            }
        };
        if p.seq != self.seq || !matches!(self.state, SendState::Sending | SendState::Waiting) {
            self.stats.stale += 1;
            return None;
        }
        self.state = SendState::Done;
        Some(p.payload)
    }
}

/// What a frame did at the receiver.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RxEvent {
    /// A fragment of a message still being reassembled.
    Partial,
    /// A whole message (`len` bytes at the start of the buffer): run it, then [`Receiver::reply`].
    Message(usize),
    /// The last message again (its reply was lost): send [`Receiver::resend`].
    Duplicate,
    /// Older than the last message, or not ours: dropped.
    Dropped(Option<Reject>),
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct RxStats {
    pub messages: u32,
    pub duplicates: u32,
    pub replayed: u32,
    pub rejected: u32,
}

/// The loader's end.
#[derive(Clone, Copy, Debug)]
pub struct Receiver {
    pub session: Session,
    /// The last whole message (0: none yet).
    done: u16,
    /// Reassembling: its seq, fragment count, fragments seen (bitmask), length so far.
    cur: Option<(u16, u8, u16, usize)>,
    reply: [u8; MAX_REPLY],
    reply_len: usize,
    pub stats: RxStats,
}

impl Receiver {
    pub fn new(session: Session) -> Self {
        Receiver { session, done: 0, cur: None, reply: [0; MAX_REPLY], reply_len: 0, stats: RxStats::default() }
    }

    /// Take a frame; fragments go into `buf` (at least [`MAX_MSG`] bytes or the largest
    /// message expected).
    pub fn on_frame(&mut self, f: &[u8], buf: &mut [u8]) -> RxEvent {
        let p = match parse(&self.session, hmac8::<Sha256>, f) {
            Ok(p) => p,
            Err(e) => {
                self.stats.rejected += 1;
                return RxEvent::Dropped(Some(e));
            }
        };
        if p.kind != KIND_MSG {
            return RxEvent::Dropped(None);
        }
        if p.seq == self.done && self.done != 0 {
            self.stats.duplicates += 1;
            return RxEvent::Duplicate;
        }
        if p.seq < self.done || p.seq == 0 {
            self.stats.replayed += 1;
            return RxEvent::Dropped(None);
        }
        let (seq, count, mut seen, mut len) = match self.cur {
            Some(c) if c.0 == p.seq && c.1 == p.count => c,
            // A newer message replaces a half-assembled one (its sender gave up on it).
            Some(c) if c.0 > p.seq => {
                self.stats.replayed += 1;
                return RxEvent::Dropped(None);
            }
            _ => (p.seq, p.count, 0u16, 0usize),
        };
        let off = p.idx as usize * FRAG;
        let last = p.idx + 1 == count;
        if (!last && p.payload.len() != FRAG) || off + p.payload.len() > buf.len() {
            self.stats.rejected += 1;
            return RxEvent::Dropped(Some(Reject::Shape));
        }
        if seen & (1 << p.idx) == 0 {
            buf[off..off + p.payload.len()].copy_from_slice(p.payload);
            seen |= 1 << p.idx;
            if last {
                len = off + p.payload.len();
            }
        }
        if seen.count_ones() as u8 == count {
            self.cur = None;
            self.done = seq;
            self.reply_len = 0;
            self.stats.messages += 1;
            return RxEvent::Message(len);
        }
        self.cur = Some((seq, count, seen, len));
        RxEvent::Partial
    }

    /// The reply to the last whole message (cached for a duplicate); returns the frame length.
    pub fn reply(&mut self, payload: &[u8], out: &mut [u8]) -> usize {
        if payload.len() > MAX_REPLY || self.done == 0 {
            return 0;
        }
        self.reply[..payload.len()].copy_from_slice(payload);
        self.reply_len = payload.len();
        build(&self.session, hmac8::<Sha256>, self.done, 0, 1, KIND_REPLY, payload, out)
    }

    /// The cached reply again (for [`RxEvent::Duplicate`]); 0 if none was made.
    pub fn resend(&self, out: &mut [u8]) -> usize {
        if self.reply_len == 0 {
            return 0;
        }
        build(&self.session, hmac8::<Sha256>, self.done, 0, 1, KIND_REPLY, &self.reply[..self.reply_len], out)
    }
}

/// The loader's end over the C ABI (firmware/ota/ota_ffi.h): one tunnel session at a
/// time on the loader's loop task, so it lives in a static here, like the OTA session.
pub mod capi {
    use super::*;

    /// Reassembly room: an `ota_chunk` (4 KB of image + its envelope) is 3 fragments.
    pub const RX_CAP: usize = FRAG * 4;

    struct Loader {
        rx: Receiver,
        buf: [u8; RX_CAP],
    }

    static mut LOADER: Option<Loader> = None;

    fn loader() -> &'static mut Option<Loader> {
        // SAFETY: the loader's loop task is the only caller.
        unsafe { &mut *core::ptr::addr_of_mut!(LOADER) }
    }

    /// Open the session the app's handoff record named (key K, tag).
    #[no_mangle]
    pub unsafe extern "C" fn ota_tunnel_open(key: *const u8, tag: u32) {
        let mut k = [0u8; 16];
        core::ptr::copy_nonoverlapping(key, k.as_mut_ptr(), 16);
        *loader() = Some(Loader { rx: Receiver::new(Session { key: k, tag }), buf: [0; RX_CAP] });
    }

    /// A tunnel frame (the kind payload of a Splanc action frame from the proxy). Returns 1
    /// with `*msg`/`*len` set when a whole OTA message is ready (run it, then
    /// [`ota_tunnel_reply`]); 2 for a duplicate (send [`ota_tunnel_resend`]); 0 otherwise.
    #[no_mangle]
    pub unsafe extern "C" fn ota_tunnel_rx(frame: *const u8, n: u32, msg: *mut *const u8, len: *mut u32) -> u32 {
        let Some(l) = loader().as_mut() else { return 0 };
        let f = core::slice::from_raw_parts(frame, n as usize);
        match l.rx.on_frame(f, &mut l.buf) {
            RxEvent::Message(m) => {
                *msg = l.buf.as_ptr();
                *len = m as u32;
                1
            }
            RxEvent::Duplicate => 2,
            _ => 0,
        }
    }

    /// The tunnel frame answering the last message with `payload` (the OTA reply); its
    /// length, 0 if it does not fit.
    #[no_mangle]
    pub unsafe extern "C" fn ota_tunnel_reply(payload: *const u8, n: u32, out: *mut u8, cap: u32) -> u32 {
        let Some(l) = loader().as_mut() else { return 0 };
        l.rx.reply(core::slice::from_raw_parts(payload, n as usize), core::slice::from_raw_parts_mut(out, cap as usize)) as u32
    }

    /// The cached reply again (a duplicate message).
    #[no_mangle]
    pub unsafe extern "C" fn ota_tunnel_resend(out: *mut u8, cap: u32) -> u32 {
        let Some(l) = loader().as_ref() else { return 0 };
        l.rx.resend(core::slice::from_raw_parts_mut(out, cap as usize)) as u32
    }

    /// (messages, duplicates, replayed, rejected) for the loader's status line.
    #[no_mangle]
    pub unsafe extern "C" fn ota_tunnel_stats(out: *mut u32) {
        let s = loader().as_ref().map(|l| l.rx.stats).unwrap_or_default();
        for (i, v) in [s.messages, s.duplicates, s.replayed, s.rejected].into_iter().enumerate() {
            *out.add(i) = v;
        }
    }
}
