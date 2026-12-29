//! Heapless BLE RX parse/reassembly — the bounded HCI/L2CAP/ATT layer. Same
//! discipline as the 802.11 side (`ieee80211`):
//!
//!   * [`L2capReassembler`] recombines an L2CAP PDU across HCI-ACL fragments into
//!     a fixed [`Buf`]; an over-length recombination (the L2CAP length field and
//!     the fragment stream are untrusted (remotely supplied)) becomes `Err(Overflow)`,
//!     never an out-of-bounds write.
//!   * [`att`] parses ATT PDUs bounded by the input slice — no out-of-bounds
//!     reads on a truncated or over-declared length.
//!
//! Zero allocation; bounded by input.

use crate::blemesh::frame_head;
use crate::rx::{Buf, Overflow};

/// BLE spec caps an L2CAP PDU (LE) well under this; size to the controller's RX.
pub const L2CAP_MAX: usize = 1024;

/// HCI ACL data packet header: `[handle:2][total_len:2][payload...]`.
/// The first fragment of an L2CAP PDU additionally starts with the L2CAP header
/// `[len:2][cid:2]`. All accessors are bounds-checked.
pub struct AclPacket<'a> {
    pub handle: u16,
    pub pb_flag: u8, // packet-boundary flag (start vs continuation)
    pub payload: &'a [u8],
}

impl<'a> AclPacket<'a> {
    pub fn parse(buf: &'a [u8]) -> Option<AclPacket<'a>> {
        if buf.len() < 4 {
            return None;
        }
        let hf = u16::from_le_bytes([buf[0], buf[1]]);
        let total = u16::from_le_bytes([buf[2], buf[3]]) as usize;
        if 4 + total > buf.len() {
            return None; // declared length runs past the buffer
        }
        Some(AclPacket {
            handle: hf & 0x0fff,
            pb_flag: ((hf >> 12) & 0x3) as u8,
            payload: &buf[4..4 + total],
        })
    }
    /// PB flag 0b10 = first fragment of a higher-layer (L2CAP) message.
    pub fn is_start(&self) -> bool {
        self.pb_flag == 0b10 || self.pb_flag == 0b00
    }
}

/// Recombine an L2CAP PDU across ACL fragments into a fixed buffer. The L2CAP
/// length field and the fragment stream are untrusted (remotely supplied); every append is
/// bounded and an over-length recombination is dropped, not written out of bounds.
pub struct L2capReassembler {
    buf: Buf<L2CAP_MAX>,
    expected: usize, // full L2CAP PDU length (4 + payload) once known
    have_header: bool,
}

impl L2capReassembler {
    pub const fn new() -> Self {
        L2capReassembler { buf: Buf::new(), expected: 0, have_header: false }
    }
    pub fn reset(&mut self) {
        self.buf = Buf::new();
        self.expected = 0;
        self.have_header = false;
    }

    /// Feed one ACL packet. On completion returns the recombined L2CAP PDU
    /// `[len:2][cid:2][payload...]`; `Ok(None)` while more fragments are needed;
    /// `Err(Overflow)` if the declared/streamed length exceeds `L2CAP_MAX`.
    pub fn push(&mut self, pkt: &AclPacket<'_>) -> Result<Option<&[u8]>, Overflow> {
        if pkt.is_start() {
            self.reset();
            if pkt.payload.len() >= 2 {
                // L2CAP length (payload len) + 4 for the L2CAP header itself.
                let l2len = u16::from_le_bytes([pkt.payload[0], pkt.payload[1]]) as usize;
                self.expected = l2len + 4;
                self.have_header = true;
                if self.expected > L2CAP_MAX {
                    return Err(Overflow); // reject an over-long PDU up front
                }
            }
        }
        self.buf.extend(pkt.payload)?; // bounded — never overruns L2CAP_MAX
        if self.have_header && self.buf.len() >= self.expected {
            return Ok(Some(&self.buf.as_slice()[..self.expected]));
        }
        Ok(None)
    }
}

impl Default for L2capReassembler {
    fn default() -> Self {
        Self::new()
    }
}

/// Bounded ATT PDU parsing (runs on the recombined L2CAP payload for CID 0x0004).
pub mod att {
    /// One ATT PDU: opcode + the (borrowed) parameters, bounded by the input.
    pub struct AttPdu<'a> {
        pub opcode: u8,
        pub params: &'a [u8],
    }

    impl<'a> AttPdu<'a> {
        pub fn parse(l2cap_payload: &'a [u8]) -> Option<AttPdu<'a>> {
            let (&opcode, params) = l2cap_payload.split_first()?;
            Some(AttPdu { opcode, params })
        }
    }

    /// Parse a Write Request's `[handle:2][value...]` without trusting any
    /// embedded length — the value is exactly the remaining bytes, bounded.
    pub fn write_req<'a>(pdu: &'a AttPdu<'a>) -> Option<(u16, &'a [u8])> {
        const ATT_WRITE_REQ: u8 = 0x12;
        if pdu.opcode != ATT_WRITE_REQ || pdu.params.len() < 2 {
            return None;
        }
        let handle = u16::from_le_bytes([pdu.params[0], pdu.params[1]]);
        Some((handle, &pdu.params[2..]))
    }
}

/// The answer to a player request that came while the session had no room to receive it
/// ([`FrameRx::take_refused`]): the app protocol's `ServerMessage{error{code: "busy"}}`,
/// already encoded, so sending it needs no memory. The app treats `busy` as "short of
/// memory for a moment" and asks again (web client.ts). Checked against the protocol's
/// encoder in firmware/player_app/tests/busy_reply.rs.
pub static PLAYER_BUSY_REPLY: &[u8] = b"\x4a\x2f\x0a\x04busy\x12\x27short of memory for a moment, try again";

/// Inbound `[u32 BE len][payload]` frames from a GATT write stream, reassembled in a
/// buffer the caller provides (heap, held while a central is connected). One whole
/// frame is handed out IN PLACE ([`FrameRx::peek`]) and dropped after its reply
/// ([`FrameRx::consume`]): no second copy of a request, so answering one needs no memory
/// beyond the buffer the session opened with (#2225, D-962).
///
/// Without a buffer (the session found no room for it), a write that begins a player
/// frame (no mesh flag) is remembered ([`FrameRx::take_refused`]) so the request gets a
/// "busy" answer instead of silence.
pub struct FrameRx {
    ptr: *mut u8,
    cap: usize,
    len: usize,
    refused: bool,
    /// A frame is handed out ([`FrameRx::peek`]) and not yet consumed: bytes keep their
    /// place until then (a push only appends; a mesh take waits).
    held: bool,
}

impl FrameRx {
    pub const fn new() -> Self {
        FrameRx { ptr: core::ptr::null_mut(), cap: 0, len: 0, refused: false, held: false }
    }

    /// Use `cap` bytes at `ptr` (null: none) as the reassembly buffer, empty.
    ///
    /// # Safety
    /// `ptr..ptr+cap` stays valid and exclusively this reassembler's until [`FrameRx::detach`].
    pub unsafe fn attach(&mut self, ptr: *mut u8, cap: usize) {
        self.ptr = ptr;
        self.cap = if ptr.is_null() { 0 } else { cap };
        self.len = 0;
        self.held = false;
    }

    /// Stop using the buffer (the caller frees it); returns it (null if none).
    pub fn detach(&mut self) -> *mut u8 {
        let p = self.ptr;
        *self = FrameRx::new();
        p
    }

    pub fn ready(&self) -> bool {
        !self.ptr.is_null()
    }

    pub fn as_slice(&self) -> &[u8] {
        if self.ptr.is_null() {
            return &[];
        }
        // SAFETY: len <= cap, inside the attached buffer.
        unsafe { core::slice::from_raw_parts(self.ptr, self.len) }
    }

    /// Append a GATT write's bytes; on overflow (a desync), resync from empty (while a frame
    /// is handed out, the write is dropped instead). Without a buffer, remember a player
    /// request so it can be answered "busy".
    pub fn push(&mut self, chunk: &[u8]) {
        if self.ptr.is_null() {
            if frame_head(chunk).is_some_and(|(mesh, _)| !mesh) {
                self.refused = true;
            }
            return;
        }
        if self.len + chunk.len() > self.cap {
            if !self.held {
                self.len = 0;
            }
            return;
        }
        // SAFETY: len + chunk.len() <= cap.
        unsafe { core::ptr::copy_nonoverlapping(chunk.as_ptr(), self.ptr.add(self.len), chunk.len()) };
        self.len += chunk.len();
    }

    /// Whether a player request arrived with no buffer to receive it (cleared by the call).
    pub fn take_refused(&mut self) -> bool {
        core::mem::replace(&mut self.refused, false)
    }

    /// The next whole frame of the given kind (`mesh`) at most `max` bytes long, in place:
    /// (payload, length). None while it is still arriving, or the other kind's turn. A bad
    /// length resyncs from empty. Valid until [`FrameRx::consume`] or [`FrameRx::detach`].
    pub fn peek(&mut self, mesh: bool, max: usize) -> Option<(*const u8, usize)> {
        let (is_mesh, flen) = frame_head(self.as_slice())?;
        if is_mesh != mesh {
            return None;
        }
        if flen == 0 || flen > max {
            self.len = 0;
            return None;
        }
        if self.len < 4 + flen {
            return None;
        }
        self.held = true;
        // SAFETY: 4 + flen <= len.
        Some((unsafe { self.ptr.add(4) as *const u8 }, flen))
    }

    /// Drop the frame [`FrameRx::peek`] returned, keeping any bytes of the next one.
    pub fn consume(&mut self) {
        self.held = false;
        let Some((_, flen)) = frame_head(self.as_slice()) else { return };
        let n = 4 + flen;
        if n >= self.len {
            self.len = 0;
            return;
        }
        // SAFETY: n < len; overlapping move within the buffer.
        unsafe { core::ptr::copy(self.ptr.add(n), self.ptr, self.len - n) };
        self.len -= n;
    }

    /// [`FrameRx::peek`] + copy into `out` + [`FrameRx::consume`] (the mesh link's frames,
    /// which it keeps). 0 if none; a frame larger than `out` is dropped with a resync.
    pub fn take(&mut self, out: &mut [u8], mesh: bool, max: usize) -> usize {
        if self.held {
            return 0; // a player request is being answered in place: wait for its consume
        }
        let Some((p, n)) = self.peek(mesh, max) else { return 0 };
        if out.len() < n {
            self.len = 0;
            return 0;
        }
        // SAFETY: peek's frame is inside the buffer.
        out[..n].copy_from_slice(unsafe { core::slice::from_raw_parts(p, n) });
        self.consume();
        n
    }
}

/// A length-prefixed reply (`[u32 BE len][reply]`) sent in chunks straight from the
/// caller's buffer: no copy, so no allocation. A reply goes out whatever the heap holds
/// (#2225: at 580+580 with the mesh starting, a 2,052 B copy found a largest block of
/// 1,108 B and the phone got silence). The caller keeps the reply alive and drains it
/// before it changes (the player transport drains synchronously), then calls [`end`].
///
/// [`end`]: ReplyDrain::end
pub struct ReplyDrain {
    prefix: [u8; 4],
    src: *const u8,
    len: usize,
    off: usize, // into prefix ++ reply
}

impl ReplyDrain {
    pub const fn new() -> Self {
        ReplyDrain { prefix: [0; 4], src: core::ptr::null(), len: 0, off: 0 }
    }

    /// Begin draining `len` bytes at `src` (replacing any reply still draining).
    ///
    /// # Safety
    /// `src..src+len` stays valid and unchanged until [`ReplyDrain::end`] or the next start.
    pub unsafe fn start(&mut self, src: *const u8, len: usize) {
        self.prefix = (len as u32).to_be_bytes();
        self.src = src;
        self.len = if src.is_null() { 0 } else { len };
        self.off = 0;
    }

    /// Bytes of prefix + reply in all (0 when nothing is draining).
    pub fn total(&self) -> usize {
        if self.src.is_null() {
            0
        } else {
            4 + self.len
        }
    }

    /// Whether part of a reply is still to go.
    pub fn pending(&self) -> bool {
        self.off < self.total()
    }

    /// Copy the next up to `dst.len()` bytes of prefix + reply into `dst`; returns how many.
    pub fn next(&mut self, dst: &mut [u8]) -> usize {
        let mut n = 0;
        while n < dst.len() && self.pending() {
            let b = if self.off < 4 {
                self.prefix[self.off]
            } else {
                // SAFETY: off - 4 < len, inside the caller's live reply (start's contract).
                unsafe { *self.src.add(self.off - 4) }
            };
            dst[n] = b;
            n += 1;
            self.off += 1;
        }
        n
    }

    /// Abandon what is left (no link) or finish: the reply is no longer referenced.
    pub fn end(&mut self) {
        *self = ReplyDrain::new();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn acl(handle: u16, pb: u8, payload: &[u8]) -> [u8; 4 + 64] {
        let mut b = [0u8; 4 + 64];
        let hf = (handle & 0x0fff) | ((pb as u16) << 12);
        b[0..2].copy_from_slice(&hf.to_le_bytes());
        b[2..4].copy_from_slice(&(payload.len() as u16).to_le_bytes());
        b[4..4 + payload.len()].copy_from_slice(payload);
        b
    }

    #[test]
    fn acl_parse_is_bounded() {
        assert!(AclPacket::parse(&[0, 0, 0]).is_none()); // < 4 bytes
        // total_len=100 but only 2 payload bytes present -> rejected, no OOB.
        assert!(AclPacket::parse(&[0, 0, 100, 0, 1, 2]).is_none());
    }

    #[test]
    fn l2cap_reassembly_recombines() {
        // L2CAP PDU: len=6, cid=4, 6 bytes of ATT -> total 10 bytes, split 5+5.
        let mut full = [0u8; 10];
        full[0..2].copy_from_slice(&6u16.to_le_bytes()); // l2cap len
        full[2..4].copy_from_slice(&4u16.to_le_bytes()); // cid = ATT
        full[4..10].copy_from_slice(&[0x12, 0x03, 0x00, 0xaa, 0xbb, 0xcc]);
        let mut r = L2capReassembler::new();
        let p0 = acl(0x40, 0b10, &full[0..5]);
        let p1 = acl(0x40, 0b01, &full[5..10]);
        assert!(matches!(r.push(&AclPacket::parse(&p0[..9]).unwrap()), Ok(None)));
        let out = r.push(&AclPacket::parse(&p1[..9]).unwrap()).unwrap().unwrap();
        assert_eq!(out.len(), 10);
        // ATT write-req parse on the recombined payload.
        let att = att::AttPdu::parse(&out[4..]).unwrap();
        let (h, v) = att::write_req(&att).unwrap();
        assert_eq!(h, 0x0003);
        assert_eq!(v, &[0xaa, 0xbb, 0xcc]);
    }

    #[test]
    fn l2cap_reassembly_rejects_overlong_pdu() {
        // A declared L2CAP length far past L2CAP_MAX -> Err up front, never
        // allocates or overruns.
        let mut hdr = [0u8; 8];
        hdr[0..2].copy_from_slice(&(L2CAP_MAX as u16 + 100).to_le_bytes());
        hdr[2..4].copy_from_slice(&4u16.to_le_bytes());
        let p = acl(0x40, 0b10, &hdr);
        let mut r = L2capReassembler::new();
        assert_eq!(r.push(&AclPacket::parse(&p[..12]).unwrap()), Err(Overflow));
    }

    #[test]
    fn reply_drain_sends_any_reply_without_a_copy() {
        // The largest reply the player sends (PLAYER_REPLY_MAX, 2,048 B: larger than the
        // 1,108 B largest block seen during MESH ON) in 244 B notifications.
        let reply: [u8; 2048] = core::array::from_fn(|i| (i * 7 + 3) as u8);
        let mut d = ReplyDrain::new();
        assert!(!d.pending());
        unsafe { d.start(reply.as_ptr(), reply.len()) };
        assert_eq!(d.total(), 2052);
        let mut got = [0u8; 2052];
        let mut at = 0;
        let mut chunk = [0u8; 244];
        loop {
            let n = d.next(&mut chunk);
            if n == 0 {
                break;
            }
            got[at..at + n].copy_from_slice(&chunk[..n]);
            at += n;
        }
        assert_eq!(at, 2052);
        assert_eq!(&got[..4], &2048u32.to_be_bytes());
        assert_eq!(&got[4..], &reply[..]);
        assert!(!d.pending());
        d.end();
        assert_eq!(d.total(), 0);
    }

    #[test]
    fn reply_drain_small_chunks_and_restart() {
        let a = [1u8, 2, 3];
        let b = [9u8; 5];
        let mut d = ReplyDrain::new();
        unsafe { d.start(a.as_ptr(), a.len()) };
        let mut c = [0u8; 2];
        assert_eq!(d.next(&mut c), 2);
        assert_eq!(c, [0, 0]);
        // A new reply replaces the rest of the old one.
        unsafe { d.start(b.as_ptr(), b.len()) };
        let mut all = [0u8; 16];
        let n = d.next(&mut all);
        assert_eq!(&all[..n], &[0, 0, 0, 5, 9, 9, 9, 9, 9]);
        // Abandoned mid-reply: nothing more, nothing referenced.
        unsafe { d.start(a.as_ptr(), a.len()) };
        assert_eq!(d.next(&mut c), 2);
        d.end();
        assert!(!d.pending());
        assert_eq!(d.next(&mut all), 0);
    }

    fn frame(mesh: bool, payload: &[u8]) -> [u8; 64] {
        let mut b = [0u8; 64];
        let v = payload.len() as u32 | if mesh { crate::blemesh::MESH_FLAG } else { 0 };
        b[..4].copy_from_slice(&v.to_be_bytes());
        b[4..4 + payload.len()].copy_from_slice(payload);
        b
    }

    #[test]
    fn frame_rx_hands_out_a_request_in_place() {
        let mut store = [0u8; 128];
        let mut rx = FrameRx::new();
        unsafe { rx.attach(store.as_mut_ptr(), store.len()) };
        let a = frame(false, b"hello");
        let b = frame(false, b"get");
        rx.push(&a[..3]); // a write split mid-header
        assert!(rx.peek(false, 64).is_none());
        rx.push(&a[3..9]);
        rx.push(&b[..7]); // the next request, already arriving
        let (p, n) = rx.peek(false, 64).unwrap();
        assert_eq!(unsafe { core::slice::from_raw_parts(p, n) }, b"hello");
        // In place: the pointer is inside the session's buffer, no copy anywhere.
        assert_eq!(p, unsafe { store.as_ptr().add(4) });
        rx.consume();
        let (p, n) = rx.peek(false, 64).unwrap();
        assert_eq!(unsafe { core::slice::from_raw_parts(p, n) }, b"get");
        rx.consume();
        assert!(rx.peek(false, 64).is_none());
        assert_eq!(rx.as_slice().len(), 0);
        assert!(!rx.take_refused());
    }

    #[test]
    fn frame_rx_keeps_a_handed_out_request_in_place() {
        let mut store = [0u8; 24];
        let mut rx = FrameRx::new();
        unsafe { rx.attach(store.as_mut_ptr(), store.len()) };
        rx.push(&frame(false, b"req")[..7]);
        rx.push(&frame(true, b"m")[..5]); // a mesh frame queued behind it
        let (p, n) = rx.peek(false, 64).unwrap();
        rx.push(&[9u8; 20]); // would overflow: dropped, the request stays put
        let mut out = [0u8; 8];
        assert_eq!(rx.take(&mut out, true, 64), 0); // no move while it's answered
        assert_eq!(unsafe { core::slice::from_raw_parts(p, n) }, b"req");
        rx.consume();
        assert_eq!(rx.take(&mut out, true, 64), 1);
        assert_eq!(out[0], b'm');
    }

    #[test]
    fn frame_rx_with_no_buffer_answers_busy_not_silence() {
        // The session found no room for its buffer (largest block 1,108 B while the mesh
        // starts): the request can't be read, but it is noticed, so the phone gets "busy".
        let mut rx = FrameRx::new();
        unsafe { rx.attach(core::ptr::null_mut(), 1540) };
        assert!(!rx.ready());
        let req = frame(false, b"hello");
        rx.push(&req[..9]);
        rx.push(&req[9..12]); // a continuation write: no head of its own, still one request
        assert!(rx.peek(false, 64).is_none());
        assert!(rx.take_refused());
        assert!(!rx.take_refused()); // one answer per refusal
        // A mesh peer's frame is not a phone request: no player "busy" for it.
        rx.push(&frame(true, b"m")[..5]);
        assert!(!rx.take_refused());
    }

    #[test]
    fn frame_rx_mesh_and_bad_lengths() {
        let mut store = [0u8; 32];
        let mut rx = FrameRx::new();
        unsafe { rx.attach(store.as_mut_ptr(), store.len()) };
        rx.push(&frame(true, b"abc")[..7]);
        assert!(rx.peek(false, 64).is_none()); // the mesh's turn
        let mut out = [0u8; 8];
        assert_eq!(rx.take(&mut out, true, 64), 3);
        assert_eq!(&out[..3], b"abc");
        rx.push(&frame(false, &[7u8; 20])[..24]);
        assert!(rx.peek(false, 10).is_none()); // over the maximum: resync
        assert_eq!(rx.as_slice().len(), 0);
        rx.push(&[0u8; 40]); // overflow: resync from empty
        assert_eq!(rx.as_slice().len(), 0);
        assert_eq!(rx.detach(), store.as_mut_ptr());
        assert!(!rx.ready());
    }
}
