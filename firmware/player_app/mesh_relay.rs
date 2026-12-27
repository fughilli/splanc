//! Member updates through a relay member (docs/design/mesh-discovery-invite.md §19.7, owner
//! decision D-921): the firmware's two ends of splanc_mesh::ota_relay.
//!
//! - **Gateway** ([`RelayOut`]): a member it can't hear on Wi-Fi is updated through a member
//!   that does. The app's tunnel messages go to that relay as mesh pieces (bulk pacing and
//!   priority, want-ack); its reports and the loader's replies come back. The handoff goes to
//!   the target once the relay is ready, naming the relay as the proxy.
//! - **Relay** (in mesh_ffi.rs): its own [`crate::mesh_proxy::Proxy`] runs the one-hop tunnel
//!   to the target's loader; the gateway's pieces are put together in the proxy's buffer,
//!   and the loader's reply goes back in pieces.
//!
//! Off costs no RAM: the gateway's message buffer is malloc'd for the update and freed when
//! it ends (as the proxy's).

use splanc_mesh::backhaul::NodeId;
use splanc_mesh::member_ota::{OtaRelay, MANIFEST_LEN};
use splanc_mesh::ota_relay::{max_message, Out, Piece, T_BACK};

use crate::mesh_proxy::MSG_CAP;

extern "C" {
    fn malloc(n: usize) -> *mut u8;
    fn free(p: *mut u8);
}

/// The gateway's relayed update: the protocol state, the message being sent, and what the
/// target's handoff needs once the relay is ready.
pub struct RelayOut {
    pub out: Out,
    /// The admin connection that started it (its session seals the commands).
    pub conn: usize,
    pub cmd: OtaRelay,
    pub manifest: [u8; MANIFEST_LEN],
    pub channel: u8,
    buf: *mut u8,
    len: usize,
}

impl RelayOut {
    /// None: no memory.
    pub fn new(cmd: OtaRelay, conn: usize, manifest: [u8; MANIFEST_LEN], channel: u8, now_us: i64) -> Option<RelayOut> {
        // SAFETY: a plain C allocation, freed in Drop.
        let buf = unsafe { malloc(MSG_CAP) };
        if buf.is_null() {
            return None;
        }
        Some(RelayOut { out: Out::new(cmd.node, cmd.target, cmd.tag, now_us), conn, cmd, manifest, channel, buf, len: 0 })
    }

    pub fn target(&self) -> NodeId {
        self.cmd.target
    }

    /// The message being sent.
    pub fn msg(&self) -> &[u8] {
        // SAFETY: buf holds MSG_CAP bytes for the RelayOut's life; len <= MSG_CAP.
        unsafe { core::slice::from_raw_parts(self.buf, self.len) }
    }

    /// The app's next message, in pieces of `size`. False: one is in flight (or the relay
    /// never got ready), or it is too long.
    pub fn send(&mut self, m: &[u8], size: usize, now_us: i64) -> bool {
        if m.len() > MSG_CAP || m.len() > max_message(size) || !self.out.begin(m.len(), size, now_us) {
            return false;
        }
        // SAFETY: as msg(); the protocol state was just told about a new message.
        unsafe { core::slice::from_raw_parts_mut(self.buf, MSG_CAP)[..m.len()].copy_from_slice(m) };
        self.len = m.len();
        true
    }

    /// The next piece to send, into `out`.
    pub fn piece(&self, out: &mut [u8]) -> Option<usize> {
        self.out.piece(self.msg(), out)
    }
}

impl Drop for RelayOut {
    fn drop(&mut self) {
        // SAFETY: allocated in new(), freed once.
        unsafe { free(self.buf) };
    }
}

/// The relay's reply going back: piece `next` of the reply to message `seq`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ReplyBack {
    pub seq: u16,
    pub next: u8,
}

/// Piece `next` of `reply` (the loader's answer to `seq`), into `out`; None once all went.
pub fn reply_piece(tag: u32, back: &ReplyBack, reply: &[u8], size: usize, out: &mut [u8]) -> Option<usize> {
    let pieces = reply.len().div_ceil(size).max(1);
    if back.next as usize >= pieces {
        return None;
    }
    Piece::write(T_BACK, tag, back.seq, reply, size, back.next as usize, out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use splanc_mesh::ota_relay::{OutAction, OutState, write_ready, T_SEG};

    #[test]
    fn the_gateway_end_holds_a_message_until_ready_and_sends_it_in_pieces() {
        let cmd = OtaRelay { node: 0x1130, target: 0x3170, tag: 7, key: [1; 16] };
        let mut r = RelayOut::new(cmd, 0, [5; MANIFEST_LEN], 6, 0).unwrap();
        let m: Vec<u8> = (0..4136).map(|j| j as u8).collect();
        assert!(r.send(&m, 188, 0));
        assert!(!r.send(&m, 188, 0), "one at a time");
        let mut b = [0u8; 256];
        assert!(r.piece(&mut b).is_none(), "nothing before the relay is ready");
        let k = write_ready(7, true, &[2, 0, 0, 0, 0x11, 0x30], &mut b).unwrap();
        let ready = b[..k].to_vec();
        assert_eq!(r.out.on_back(0x1130, &ready), Some(OutAction::Handoff([2, 0, 0, 0, 0x11, 0x30])));
        assert_eq!(r.out.state, OutState::Sending);
        let mut pieces = 0;
        let mut t = 0;
        while let Some(n) = r.piece(&mut b) {
            let p = Piece::parse(&b[..n]).unwrap();
            assert_eq!((p.kind, p.tag, p.idx as usize), (T_SEG, 7, pieces));
            r.out.sent(t);
            t += 20_000;
            pieces += 1;
        }
        assert_eq!(pieces, m.len().div_ceil(188));
        // A reply of 40 bytes is one piece; then none.
        let reply = [9u8; 40];
        let mut back = ReplyBack { seq: 1, next: 0 };
        assert!(reply_piece(7, &back, &reply, 188, &mut b).is_some());
        back.next = 1;
        assert!(reply_piece(7, &back, &reply, 188, &mut b).is_none());
    }
}
