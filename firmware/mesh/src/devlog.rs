//! A mesh member's device log, read through the gateway (docs/design/device-log.md, PR L3).
//!
//! The app asks the fixture it is connected to for `GetDeviceLog{node = X}` (the same arm it
//! reads that fixture's own log with, `node = 0`). The gateway does not relay the arm as a
//! control: it sends member X one request on the [`Port::DevLog`](crate::ports::Port::DevLog)
//! port and pushes X's one-frame answer to the app as the `device_log` reply. Everything about
//! it is the lowest priority:
//!
//! - **Admission at the gateway** ([`Gate::admit`]). At most one read in flight; refused
//!   `busy` while any control was queued or sent in the last [`QUIET_US`], while the mesh's
//!   control queue is not empty (the outbox holds anything, a live update is pending, or a
//!   relayed control still collects answers), and more often than once per [`MIN_GAP_US`]
//!   (the global rate cap). A refusal is a reply on the app's own request; nothing goes on the
//!   air. The app pages slowly and backs off on `busy`.
//! - **On the air.** The request and the answer are unicast and never ACKed (an ACK would be a
//!   high-priority frame in the gateway's outbox). Port 27 is at or above `BULK`: the lowest
//!   relay class (a control relay evicts it) and the lowest outbox class (a control, an ACK or a
//!   reply takes its slot when the outbox is full, and goes out before it when both are due).
//!   A lost frame is a timeout ([`TIMEOUT_US`]) and the app asks again later.
//! - **The member** answers at most once per [`MEMBER_GAP_US`] ([`MemberLimit`]), only from the
//!   transport's loop pass after its relayed controls, sized to fit ONE mesh frame: the request
//!   asks for at most [`DATA_MAX`] bytes and the member clamps again to the frame it has.
//!
//! Scope: the owner's. The gateway refuses a kiosk visitor's connection and needs the
//! connection's mesh session (as `mesh_send`); the arm is not on the relay allow-list
//! ([`crate::gateway::RELAYED`]) nor the visitor list, so no `mesh_send` can carry it. A member
//! answers any member of its mesh (the mesh envelope vouches for the sender): the read is
//! read-only and bounded.
//!
//! Wire (big-endian like the rest of the layer):
//! - request `'Q' ‖ req_id (2) ‖ ClientMessage{get_device_log{part, offset, max_bytes, source}}`
//!   (`node` dropped: to the member, 0 is itself), the member's own handler parses it;
//! - answer `'L' ‖ req_id (2) ‖ ServerMessage{device_log{…}}` from that handler; the gateway
//!   adds `node = X` before pushing it.
//!
//! Fixed-size, no allocation.

use crate::backhaul::NodeId;

/// `ClientMessage.get_device_log` (ledmapper.proto).
pub const GET_DEVICE_LOG: u32 = 161;
/// `ServerMessage.device_log` (ledmapper.proto).
pub const SMSG_DEVICE_LOG: u32 = 77;

pub const T_REQ: u8 = b'Q';
pub const T_LOG: u8 = b'L';
/// `tag ‖ req_id` in front of either body.
pub const HDR: usize = 3;

/// A read is refused while a control went out (or was queued) this recently.
pub const QUIET_US: i64 = 500_000;
/// The global rate cap: one read per this long (4 per second).
pub const MIN_GAP_US: i64 = 250_000;
/// No answer by then: the read is over (`error = "timeout"`), the slot is free.
pub const TIMEOUT_US: i64 = 1_500_000;
/// A member answers at most this often (whatever its gateways ask).
pub const MEMBER_GAP_US: i64 = 200_000;
/// The most log bytes one mesh answer asks for. The `DeviceLog` around them (positions,
/// layout, CLOSES' 64-byte counters) must fit the same ~190-byte frame; the member clamps
/// again to what its frame holds.
pub const DATA_MAX: u32 = 128;

/// A parsed `GetDeviceLog`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Ask {
    pub part: u32,
    pub offset: u64,
    pub max_bytes: u32,
    pub source: u32,
    pub node: u32,
}

fn varint(b: &[u8], o: &mut usize) -> Option<u64> {
    let mut v = 0u64;
    for shift in (0..64).step_by(7) {
        let x = *b.get(*o)?;
        *o += 1;
        v |= u64::from(x & 0x7f) << shift;
        if x & 0x80 == 0 {
            return Some(v);
        }
    }
    None
}

fn put_varint(mut v: u64, out: &mut [u8], o: &mut usize) -> Option<()> {
    loop {
        let b = (v & 0x7f) as u8;
        v >>= 7;
        *out.get_mut(*o)? = if v == 0 { b } else { b | 0x80 };
        *o += 1;
        if v == 0 {
            return Some(());
        }
    }
}

fn varint_len(v: u64) -> usize {
    let mut n = 1;
    let mut v = v >> 7;
    while v != 0 {
        n += 1;
        v >>= 7;
    }
    n
}

/// `key ‖ len ‖ body` of a length-delimited field `f` whose body spans the rest of `b`.
fn outer(b: &[u8], f: u32) -> Option<&[u8]> {
    let mut o = 0;
    let key = varint(b, &mut o)?;
    if key != (u64::from(f) << 3) | 2 {
        return None;
    }
    let len = varint(b, &mut o)? as usize;
    (o.checked_add(len)? == b.len()).then(|| &b[o..])
}

/// The `GetDeviceLog` of one `ClientMessage{get_device_log}` frame.
pub fn parse_get(frame: &[u8]) -> Option<Ask> {
    let b = outer(frame, GET_DEVICE_LOG)?;
    let mut a = Ask::default();
    let mut o = 0;
    while o < b.len() {
        let key = varint(b, &mut o)?;
        match key & 7 {
            0 => {
                let v = varint(b, &mut o)?;
                match key >> 3 {
                    1 => a.part = v as u32,
                    2 => a.offset = v,
                    3 => a.max_bytes = v as u32,
                    4 => a.source = v as u32,
                    5 => a.node = v as u32,
                    _ => {}
                }
            }
            1 => o = o.checked_add(8)?,
            2 => {
                let n = varint(b, &mut o)? as usize;
                o = o.checked_add(n)?;
            }
            5 => o = o.checked_add(4)?,
            _ => return None,
        }
    }
    (o == b.len()).then_some(a)
}

/// Write `key(f, wire 0) ‖ v` unless `v` is 0 (proto3 default).
fn put_u(f: u32, v: u64, out: &mut [u8], o: &mut usize) -> Option<()> {
    if v == 0 {
        return Some(());
    }
    put_varint(u64::from(f) << 3, out, o)?;
    put_varint(v, out, o)
}

/// What a member is asked over the mesh: `ask` for itself (`node` 0) with `max_bytes` at
/// most [`DATA_MAX`] (0, "the device's cap", asks for [`DATA_MAX`]).
pub fn for_member(ask: &Ask) -> Ask {
    let max_bytes = if ask.max_bytes == 0 { DATA_MAX } else { ask.max_bytes.min(DATA_MAX) };
    Ask { max_bytes, node: 0, ..*ask }
}

/// `ClientMessage{get_device_log: ask}` into `out` (proto3: zero fields left out).
pub fn encode_get(ask: &Ask, out: &mut [u8]) -> Option<usize> {
    let mut body = [0u8; 40];
    let mut k = 0;
    put_u(1, ask.part.into(), &mut body, &mut k)?;
    put_u(2, ask.offset, &mut body, &mut k)?;
    put_u(3, ask.max_bytes.into(), &mut body, &mut k)?;
    put_u(4, ask.source.into(), &mut body, &mut k)?;
    put_u(5, ask.node.into(), &mut body, &mut k)?;
    let mut o = 0;
    put_varint((u64::from(GET_DEVICE_LOG) << 3) | 2, out, &mut o)?;
    put_varint(k as u64, out, &mut o)?;
    out.get_mut(o..o + k)?.copy_from_slice(&body[..k]);
    Some(o + k)
}

/// The member's request for `ask` into `out`: `'Q' ‖ req_id ‖ ClientMessage{get_device_log}`
/// of [`for_member`]`(ask)`.
pub fn member_request(req_id: u16, ask: &Ask, out: &mut [u8]) -> Option<usize> {
    let h = out.get_mut(..HDR)?;
    h[0] = T_REQ;
    h[1..3].copy_from_slice(&req_id.to_be_bytes());
    Some(HDR + encode_get(&for_member(ask), out.get_mut(HDR..)?)?)
}

/// A request's `(req_id, ClientMessage frame)`.
pub fn decode_request(body: &[u8]) -> Option<(u16, &[u8])> {
    (body.len() > HDR && body[0] == T_REQ).then(|| (u16::from_be_bytes([body[1], body[2]]), &body[HDR..]))
}

/// The member's answer: `'L' ‖ req_id ‖` its `ServerMessage{device_log}` bytes (`msg`).
pub fn encode_answer(req_id: u16, msg: &[u8], out: &mut [u8]) -> Option<usize> {
    let n = HDR + msg.len();
    let o = out.get_mut(..n)?;
    o[0] = T_LOG;
    o[1..3].copy_from_slice(&req_id.to_be_bytes());
    o[HDR..].copy_from_slice(msg);
    Some(n)
}

/// An answer's `(req_id, ServerMessage frame)`.
pub fn decode_answer(body: &[u8]) -> Option<(u16, &[u8])> {
    (body.len() > HDR && body[0] == T_LOG).then(|| (u16::from_be_bytes([body[1], body[2]]), &body[HDR..]))
}

/// The member's `ServerMessage{device_log}` with `node = node` added (the last value of a
/// scalar field wins), into `out`: the app's reply. None if `msg` is not one.
pub fn with_node(msg: &[u8], node: NodeId, out: &mut [u8]) -> Option<usize> {
    let body = outer(msg, SMSG_DEVICE_LOG)?;
    let mut extra = [0u8; 8];
    let mut k = 0;
    put_varint(3 << 3, &mut extra, &mut k)?;
    put_varint(u64::from(node), &mut extra, &mut k)?;
    let mut o = 0;
    put_varint((u64::from(SMSG_DEVICE_LOG) << 3) | 2, out, &mut o)?;
    put_varint((body.len() + k) as u64, out, &mut o)?;
    out.get_mut(o..o + body.len())?.copy_from_slice(body);
    o += body.len();
    out.get_mut(o..o + k)?.copy_from_slice(&extra[..k]);
    Some(o + k)
}

/// `ServerMessage{device_log{part, source, node, error}}` into `out`: a read not served.
pub fn error_reply(ask: &Ask, error: &str, out: &mut [u8]) -> Option<usize> {
    let mut body = [0u8; 48];
    let mut k = 0;
    put_u(1, ask.part.into(), &mut body, &mut k)?;
    put_u(2, ask.source.into(), &mut body, &mut k)?;
    put_u(3, ask.node.into(), &mut body, &mut k)?;
    put_varint((14 << 3) | 2, &mut body, &mut k)?;
    put_varint(error.len() as u64, &mut body, &mut k)?;
    body.get_mut(k..k + error.len())?.copy_from_slice(error.as_bytes());
    k += error.len();
    let mut o = 0;
    let need = varint_len((u64::from(SMSG_DEVICE_LOG) << 3) | 2) + varint_len(k as u64) + k;
    if out.len() < need {
        return None;
    }
    put_varint((u64::from(SMSG_DEVICE_LOG) << 3) | 2, out, &mut o)?;
    put_varint(k as u64, out, &mut o)?;
    out[o..o + k].copy_from_slice(&body[..k]);
    Some(o + k)
}

/// Why the gateway did not send a read (the app sees `error = "busy"` for every one).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refusal {
    /// Another read is in flight.
    InFlight,
    /// A control was queued or sent within [`QUIET_US`].
    ControlActive,
    /// The mesh's control queue is not empty.
    QueueBusy,
    /// The global rate cap ([`MIN_GAP_US`]).
    RateLimited,
}

/// The read in flight.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct InFlight {
    pub node: NodeId,
    pub req_id: u16,
    /// The app connection it answers.
    pub conn: u8,
    pub ask: Ask,
    pub deadline_us: i64,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct GateStats {
    pub sent: u32,
    pub answered: u32,
    pub timed_out: u32,
    pub stray: u32,
    pub refused_inflight: u32,
    pub refused_control: u32,
    pub refused_queue: u32,
    pub refused_rate: u32,
    /// Controls noted ([`Gate::note_control`]).
    pub controls: u32,
}

/// The gateway's admission for device-log reads (module docs).
#[derive(Clone, Copy, Debug)]
pub struct Gate {
    inflight: Option<InFlight>,
    last_control_us: Option<i64>,
    last_sent_us: Option<i64>,
    next_id: u16,
    pub stats: GateStats,
}

impl Default for Gate {
    fn default() -> Self {
        Self::new()
    }
}

impl Gate {
    pub const fn new() -> Self {
        Gate {
            inflight: None,
            last_control_us: None,
            last_sent_us: None,
            next_id: 0,
            stats: GateStats { sent: 0, answered: 0, timed_out: 0, stray: 0, refused_inflight: 0, refused_control: 0, refused_queue: 0, refused_rate: 0, controls: 0 },
        }
    }

    /// A control was queued or sent (or refused for room: it was still wanted) now.
    pub fn note_control(&mut self, now_us: i64) {
        self.last_control_us = Some(now_us);
        self.stats.controls = self.stats.controls.wrapping_add(1);
    }

    /// May a read go out now? `queue_idle`: the mesh's control queue is empty (the caller's
    /// view: outbox, live update, collecting ops). Counts the refusal.
    pub fn admit(&mut self, now_us: i64, queue_idle: bool) -> Result<(), Refusal> {
        let r = if self.inflight.is_some_and(|f| now_us < f.deadline_us) {
            Err(Refusal::InFlight)
        } else if self.last_control_us.is_some_and(|t| now_us - t < QUIET_US) {
            Err(Refusal::ControlActive)
        } else if !queue_idle {
            Err(Refusal::QueueBusy)
        } else if self.last_sent_us.is_some_and(|t| now_us - t < MIN_GAP_US) {
            Err(Refusal::RateLimited)
        } else {
            Ok(())
        };
        match r {
            Err(Refusal::InFlight) => self.stats.refused_inflight += 1,
            Err(Refusal::ControlActive) => self.stats.refused_control += 1,
            Err(Refusal::QueueBusy) => self.stats.refused_queue += 1,
            Err(Refusal::RateLimited) => self.stats.refused_rate += 1,
            Ok(()) => {}
        }
        r
    }

    /// The read [`Gate::admit`] let through goes out now: its request id.
    pub fn begin(&mut self, now_us: i64, conn: u8, node: NodeId, ask: Ask) -> u16 {
        self.next_id = self.next_id.wrapping_add(1).max(1);
        self.inflight = Some(InFlight { node, req_id: self.next_id, conn, ask, deadline_us: now_us + TIMEOUT_US });
        self.last_sent_us = Some(now_us);
        self.stats.sent += 1;
        self.next_id
    }

    /// The request could not be queued after all: free the slot (the rate cap still counts).
    pub fn abort(&mut self) {
        self.inflight = None;
    }

    /// An answer from `origin`: the read it ends, if it is the one in flight.
    pub fn on_answer(&mut self, origin: NodeId, req_id: u16) -> Option<InFlight> {
        match self.inflight {
            Some(f) if f.node == origin && f.req_id == req_id => {
                self.inflight = None;
                self.stats.answered += 1;
                Some(f)
            }
            _ => {
                self.stats.stray += 1;
                None
            }
        }
    }

    /// The read in flight, timed out now (its slot freed).
    pub fn poll(&mut self, now_us: i64) -> Option<InFlight> {
        let f = self.inflight.filter(|f| now_us >= f.deadline_us)?;
        self.inflight = None;
        self.stats.timed_out += 1;
        Some(f)
    }

    /// Connection `conn` closed: its read (if any) answers nobody.
    pub fn conn_closed(&mut self, conn: u8) {
        if self.inflight.is_some_and(|f| f.conn == conn) {
            self.inflight = None;
        }
    }

    pub fn in_flight(&self) -> Option<&InFlight> {
        self.inflight.as_ref()
    }
}

/// A member's own cap on how often it answers ([`MEMBER_GAP_US`]).
#[derive(Clone, Copy, Debug, Default)]
pub struct MemberLimit {
    last_us: Option<i64>,
    pub served: u32,
    pub dropped: u32,
}

impl MemberLimit {
    pub const fn new() -> Self {
        MemberLimit { last_us: None, served: 0, dropped: 0 }
    }

    /// May the member answer a request now? (Counts it either way.)
    pub fn allow(&mut self, now_us: i64) -> bool {
        if self.last_us.is_some_and(|t| now_us - t < MEMBER_GAP_US) {
            self.dropped += 1;
            return false;
        }
        self.last_us = Some(now_us);
        self.served += 1;
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// ClientMessage{get_device_log{part: CLOSES, offset: 300, max_bytes: 1024, node: 0x1002}}.
    fn get(part: u8, offset: u16, max: u16, node: u16) -> Vec<u8> {
        let mut body = Vec::new();
        let mut b = [0u8; 10];
        for (f, v) in [(1u32, part as u64), (2, offset as u64), (3, max as u64), (5, node as u64)] {
            if v != 0 {
                let mut o = 0;
                put_varint(u64::from(f) << 3, &mut b, &mut o).unwrap();
                put_varint(v, &mut b, &mut o).unwrap();
                body.extend_from_slice(&b[..o]);
            }
        }
        let mut v = vec![0x8a, 0x0a, body.len() as u8];
        v.extend_from_slice(&body);
        v
    }

    #[test]
    fn get_parses_and_the_member_request_drops_node_and_clamps() {
        let f = get(1, 300, 1024, 0x1002);
        let a = parse_get(&f).unwrap();
        assert_eq!(a, Ask { part: 1, offset: 300, max_bytes: 1024, source: 0, node: 0x1002 });
        let mut out = [0u8; 64];
        let n = member_request(7, &a, &mut out).unwrap();
        let (id, inner) = decode_request(&out[..n]).unwrap();
        assert_eq!(id, 7);
        let m = parse_get(inner).unwrap();
        assert_eq!(m, Ask { part: 1, offset: 300, max_bytes: DATA_MAX, source: 0, node: 0 });
        // max_bytes 0 = the device's cap: DATA_MAX here; a smaller ask stays.
        for (ask, want) in [(0, DATA_MAX), (40, 40)] {
            let n = member_request(1, &Ask { max_bytes: ask, ..a }, &mut out).unwrap();
            assert_eq!(parse_get(decode_request(&out[..n]).unwrap().1).unwrap().max_bytes, want);
        }
        // Not a get_device_log, trailing bytes, nothing.
        assert_eq!(parse_get(&[0xfa, 0x01, 0]), None);
        let mut t = get(0, 0, 0, 2);
        t.push(0);
        assert_eq!(parse_get(&t), None);
        assert_eq!(parse_get(&[]), None);
        assert_eq!(decode_request(&[T_LOG, 0, 1, 0]), None);
        assert_eq!(decode_request(&[T_REQ, 0, 1]), None);
    }

    #[test]
    fn answer_round_trips_and_gets_the_node() {
        // ServerMessage{device_log{part: TEXT(0), data: "hi"}}: 0xea 0x04 len {0x42 2 'h' 'i'}.
        let msg = [0xea, 0x04, 4, 0x42, 2, b'h', b'i'];
        let mut out = [0u8; 32];
        let n = encode_answer(9, &msg, &mut out).unwrap();
        assert_eq!(decode_answer(&out[..n]), Some((9, &msg[..])));
        let mut app = [0u8; 32];
        let k = with_node(&msg, 0x1003, &mut app).unwrap();
        // node = 0x1003 (field 3): 0x18 0x83 0x20.
        assert_eq!(&app[..k], &[0xea, 0x04, 7, 0x42, 2, b'h', b'i', 0x18, 0x83, 0x20]);
        assert_eq!(with_node(&[0xfa, 0x01, 0], 1, &mut app), None);
        assert_eq!(with_node(&msg, 1, &mut [0u8; 8]), None);
        let e = error_reply(&Ask { part: 2, node: 5, ..Ask::default() }, "busy", &mut app).unwrap();
        assert_eq!(&app[..e], &[0xea, 0x04, 10, 0x08, 2, 0x18, 5, 0x72, 4, b'b', b'u', b's', b'y']);
        assert_eq!(error_reply(&Ask::default(), "busy", &mut [0u8; 4]), None);
    }

    /// The owner rule as the gate states it: a read is refused while controls flow (and for
    /// QUIET_US after the last), while the queue is not idle, while one is in flight, and more
    /// often than the rate cap; never otherwise.
    #[test]
    fn admission() {
        let mut g = Gate::new();
        assert_eq!(g.admit(0, true), Ok(()));
        let id = g.begin(0, 0, 0x1002, Ask::default());
        assert_eq!(g.admit(1_000, true), Err(Refusal::InFlight));
        assert_eq!(g.on_answer(0x1003, id), None, "from another node");
        assert_eq!(g.on_answer(0x1002, id.wrapping_add(1)), None, "another request");
        assert_eq!(g.on_answer(0x1002, id).map(|f| f.req_id), Some(id));
        assert_eq!(g.admit(100_000, true), Err(Refusal::RateLimited));
        assert_eq!(g.admit(MIN_GAP_US, false), Err(Refusal::QueueBusy));
        assert_eq!(g.admit(MIN_GAP_US, true), Ok(()));
        // A 60 Hz drag: every read in it and for QUIET_US after the last control is refused.
        let mut t = 1_000_000;
        for _ in 0..120 {
            g.note_control(t);
            assert_eq!(g.admit(t + 1, true), Err(Refusal::ControlActive));
            t += 16_667;
        }
        let last = t - 16_667;
        assert_eq!(g.admit(last + QUIET_US - 1, true), Err(Refusal::ControlActive));
        assert_eq!(g.admit(last + QUIET_US, true), Ok(()));
        assert_eq!((g.stats.refused_control, g.stats.refused_queue, g.stats.refused_rate, g.stats.refused_inflight), (121, 1, 1, 1));
        // Timeout frees the slot; a closed connection does too.
        let id = g.begin(5_000_000, 3, 0x1002, Ask::default());
        assert_eq!(g.poll(5_000_000 + TIMEOUT_US - 1), None);
        assert_eq!(g.poll(5_000_000 + TIMEOUT_US).map(|f| (f.req_id, f.conn)), Some((id, 3)));
        assert_eq!(g.on_answer(0x1002, id), None, "late answer");
        g.begin(8_000_000, 1, 0x1002, Ask::default());
        g.conn_closed(0);
        assert!(g.in_flight().is_some());
        g.conn_closed(1);
        assert!(g.in_flight().is_none());
    }

    #[test]
    fn member_limit() {
        let mut m = MemberLimit::new();
        assert!(m.allow(0));
        assert!(!m.allow(MEMBER_GAP_US - 1));
        assert!(m.allow(MEMBER_GAP_US));
        assert_eq!((m.served, m.dropped), (2, 1));
    }
}
