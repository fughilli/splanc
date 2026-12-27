//! The gateway's member-update proxy (docs/design/mesh-discovery-invite.md §19): one
//! member update at a time. The admin's `ota_handoff` sends the member its sealed handoff
//! (manifest, this gateway's MAC and channel, session tag and key K); each `ota_tunnel`
//! frame from the app (an OTA ClientMessage for the member's loader) goes through the
//! tunnel (splanc_ota::tunnel, aux frames between mesh frames: control and time always
//! first, no fan-out op slot used) and the loader's reply comes back to the app's poll.
//!
//! Off costs no RAM: the 5.8 KB of buffers are malloc'd at the handoff and freed when the
//! update ends (the app's close, or [`IDLE_US`] without a tunnel frame).

use splanc_ota::tunnel::{self, SendState, Sender, Session, MAX_FRAME, MAX_REPLY};

use ledmapper_netstack::p2p;

/// The player's SHA-256 (swarm_net's, mbedtls-backed on the C6: the hardware SHA) for the
/// tunnel's MICs, so the image carries no second SHA-256 just for member updates.
pub struct HwSha(swarm_net::crypto::Sha256);

impl tunnel::Hash for HwSha {
    fn new() -> Self {
        HwSha(swarm_net::crypto::Sha256::new())
    }
    fn update(&mut self, data: &[u8]) {
        self.0.update(data)
    }
    fn finish(self) -> [u8; 32] {
        self.0.finish()
    }
}

/// The largest OTA message the proxy carries (an `ota_chunk`: 4 KB + its envelope).
pub const MSG_CAP: usize = tunnel::FRAG * 4;
/// No tunnel traffic this long: the update is over (the member returns to its app).
pub const IDLE_US: i64 = 150_000_000;

extern "C" {
    fn malloc(n: usize) -> *mut u8;
    fn free(p: *mut u8);
}

/// Where a tunnel message stands, for the app's poll (`MeshAdminResult.value`).
pub mod state {
    pub const IDLE: u32 = 0;
    pub const SENDING: u32 = 1;
    pub const DONE: u32 = 2;
    pub const FAILED: u32 = 3;
}

pub struct Proxy {
    pub node: u16,
    pub mac: [u8; 6],
    pub sender: Sender,
    /// MSG_CAP (the message) + p2p::OVERHEAD + MAX_FRAME (the frame being armed).
    buf: *mut u8,
    msg_len: usize,
    /// A built frame not armed yet (the radio was busy): its length.
    frame_len: usize,
    reply: [u8; MAX_REPLY],
    reply_len: usize,
    pub last_us: i64,
    pub stats: ProxyStats,
}

#[derive(Clone, Copy, Debug, Default)]
pub struct ProxyStats {
    pub messages: u32,
    pub frames: u32,
}

const BUF: usize = MSG_CAP + p2p::OVERHEAD + MAX_FRAME;

impl Proxy {
    /// None: no memory.
    pub fn new(node: u16, mac: [u8; 6], session: Session, now_us: i64) -> Option<Proxy> {
        // SAFETY: a plain C allocation, freed in Drop.
        let buf = unsafe { malloc(BUF) };
        if buf.is_null() {
            return None;
        }
        Some(Proxy { node, mac, sender: Sender::with_hash::<HwSha>(session), buf, msg_len: 0, frame_len: 0, reply: [0; MAX_REPLY], reply_len: 0, last_us: now_us, stats: ProxyStats::default() })
    }

    fn msg(&mut self) -> &mut [u8] {
        // SAFETY: buf holds BUF bytes for the proxy's life.
        unsafe { core::slice::from_raw_parts_mut(self.buf, MSG_CAP) }
    }

    fn frame(&mut self) -> &mut [u8] {
        // SAFETY: as msg(); the two ranges are disjoint.
        unsafe { core::slice::from_raw_parts_mut(self.buf.add(MSG_CAP), p2p::OVERHEAD + MAX_FRAME) }
    }

    pub fn state(&self) -> u32 {
        match self.sender.state {
            SendState::Idle => state::IDLE,
            SendState::Sending | SendState::Waiting => state::SENDING,
            SendState::Done => state::DONE,
            SendState::Failed => state::FAILED,
        }
    }

    /// The app's next message for the loader. False: one is still in flight, or too big.
    pub fn send(&mut self, m: &[u8], now_us: i64) -> bool {
        if m.len() > MSG_CAP || self.state() == state::SENDING {
            return false;
        }
        self.msg()[..m.len()].copy_from_slice(m);
        self.msg_len = m.len();
        self.reply_len = 0;
        self.last_us = now_us;
        self.stats.messages += 1;
        self.sender.begin(m.len(), now_us)
    }

    /// The message buffer, for a relay (§19.7) to put the gateway's pieces together in
    /// place; [`Proxy::send_in_place`] then sends it. Never while [`state::SENDING`].
    pub fn msg_buf(&mut self) -> &mut [u8] {
        self.msg()
    }

    /// Send the `len` bytes [`Proxy::msg_buf`] holds (a relay's reassembled message).
    pub fn send_in_place(&mut self, len: usize, now_us: i64) -> bool {
        if len > MSG_CAP || self.state() == state::SENDING {
            return false;
        }
        self.msg_len = len;
        self.reply_len = 0;
        self.frame_len = 0;
        self.last_us = now_us;
        self.stats.messages += 1;
        self.sender.begin(len, now_us)
    }

    /// The loader's reply to the last message, once it came.
    pub fn reply(&self) -> Option<&[u8]> {
        (self.state() == state::DONE).then(|| &self.reply[..self.reply_len])
    }

    /// One pass: build the next due frame and arm it as the backhaul's aux frame when the
    /// mesh queue is empty. `own`: this gateway's MAC.
    pub fn pass(&mut self, now_us: i64, own: &[u8; 6], arm: &mut dyn FnMut(&mut [u8]) -> bool) {
        if self.frame_len == 0 {
            let (len, mac) = (self.msg_len, self.mac);
            // SAFETY: msg and frame are disjoint ranges of buf.
            let msg = unsafe { core::slice::from_raw_parts(self.buf, len) };
            let out = unsafe { core::slice::from_raw_parts_mut(self.buf.add(MSG_CAP), p2p::OVERHEAD + MAX_FRAME) };
            let Some(n) = self.sender.poll(now_us, msg, &mut out[p2p::OVERHEAD..]) else { return };
            if p2p::encode(&mac, own, 0, p2p::KIND_OTA_TUNNEL, &[], out).is_none() {
                return;
            }
            self.frame_len = p2p::OVERHEAD + n;
        }
        let n = self.frame_len;
        if arm(&mut self.frame()[..n]) {
            self.frame_len = 0;
            self.stats.frames += 1;
        }
    }

    /// A tunnel frame's kind payload from the member's loader (`sa` its MAC).
    pub fn on_frame(&mut self, sa: &[u8; 6], payload: &[u8], now_us: i64) {
        if sa != &self.mac {
            return;
        }
        let mut p = payload;
        // The RX MPDU may be padded: the tunnel header says its own length.
        if p.len() >= tunnel::HEADER {
            let want = tunnel::HEADER + u16::from_le_bytes([p[10], p[11]]) as usize + tunnel::MIC;
            if want <= p.len() {
                p = &p[..want];
            }
        }
        if let Some(r) = self.sender.on_frame(p) {
            let n = r.len().min(MAX_REPLY);
            self.reply[..n].copy_from_slice(&r[..n]);
            self.reply_len = n;
            self.last_us = now_us;
        }
    }
}

impl Drop for Proxy {
    fn drop(&mut self) {
        // SAFETY: allocated in new(), freed once.
        unsafe { free(self.buf) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use splanc_ota::tunnel::{Receiver, RxEvent};

    const GW: [u8; 6] = [2, 0, 0, 0, 0, 1];
    const MEMBER: [u8; 6] = [2, 0, 0, 0, 0, 2];

    /// The proxy against a loader's receiver: each message arrives whole (as aux frames the
    /// backhaul arms only when free), the reply comes back to the app's poll, a busy radio
    /// keeps the built frame, and a lost reply is re-asked by the tunnel's retry.
    #[test]
    fn chunks_reach_the_loader_and_replies_come_back() {
        let s = Session { key: [4; 16], tag: 77 };
        let mut p = Proxy::new(0x0002, MEMBER, s, 0).unwrap();
        let mut loader = Receiver::new(s);
        let mut buf = vec![0u8; MSG_CAP];
        let mut t = 0i64;
        for (i, len) in [120usize, 4096 + 40, 4096 + 40, 60].into_iter().enumerate() {
            let msg: Vec<u8> = (0..len).map(|j| (i * 13 + j) as u8).collect();
            assert!(p.send(&msg, t));
            assert!(!p.send(&msg, t), "one at a time");
            let mut busy = i == 1; // the radio refuses the first arm of message 1
            let mut drop_reply = i == 2;
            let mut got = None;
            while p.reply().is_none() {
                t += 2_000;
                assert!(t < 60_000_000);
                let mut air: Vec<Vec<u8>> = Vec::new();
                p.pass(t, &GW, &mut |f| {
                    if busy {
                        busy = false;
                        return false;
                    }
                    air.push(f.to_vec());
                    true
                });
                for f in air {
                    let parsed = p2p::parse(&f).unwrap();
                    assert_eq!((parsed.da, parsed.sa, parsed.kind), (MEMBER, GW, p2p::KIND_OTA_TUNNEL));
                    let mut out = [0u8; MAX_FRAME];
                    let n = match loader.on_frame(parsed.payload, &mut buf) {
                        RxEvent::Message(n) => {
                            got = Some(buf[..n].to_vec());
                            loader.reply(&[0xA0, i as u8], &mut out)
                        }
                        RxEvent::Duplicate => loader.resend(&mut out),
                        _ => 0,
                    };
                    if n > 0 && !std::mem::take(&mut drop_reply) {
                        let mut padded = out[..n].to_vec();
                        padded.push(0); // an odd-length pad, as the C6's RX path adds
                        p.on_frame(&MEMBER, &padded, t);
                    }
                }
            }
            assert_eq!(got.as_deref(), Some(&msg[..]));
            assert_eq!(p.reply(), Some(&[0xA0, i as u8][..]));
            assert_eq!(p.state(), state::DONE);
        }
        assert_eq!(loader.stats.messages, 4);
        assert!(loader.stats.duplicates >= 1, "the lost reply was re-asked");
        // A stranger's frame is ignored.
        p.on_frame(&[9; 6], &[0; 30], t);
        assert_eq!(p.state(), state::DONE);
    }
}
