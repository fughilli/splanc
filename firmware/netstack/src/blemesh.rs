//! The mesh's BLE link (docs/design/mesh-discovery-invite.md §7) over the player service.
//!
//! A mesh link is one GATT connection between two lamps. It uses the player service every
//! lamp already serves, so it costs no second service and no RAM beyond this struct:
//!
//! - Frames go as on the app's player link, `[u32 BE length][bytes]`, with [`MESH_FLAG`]
//!   set in the length. The receiver's reassembler tells a mesh frame from an app request
//!   by that bit (`frame_head`).
//! - The central (the lamp that asked for the link) writes without response to the peer's
//!   player RX characteristic, at most the peer's credit window ahead of what the peer
//!   consumed. These are the same flow control and link settings an app upload uses
//!   (PR #1156: credit characteristic, ATT MTU 247, DLE 251).
//! - The peripheral notifies on its player TX characteristic, one frame at a time.
//!
//! Before the link carries frames, the central sets it up as a GATT client: it exchanges
//! MTUs, reads the peer's credit value (8 bytes: this also checks that the peer's handles
//! are this lamp's own, i.e. the same service layout), and subscribes to the TX and credit
//! notifications. Any error response fails the link (the firmware closes it).

use crate::p2p;

/// Set in a frame's length prefix: a mesh frame, not an app request.
pub const MESH_FLAG: u32 = 0x8000_0000;
/// The largest frame the link carries: a p2p frame with a full mesh body (250 bytes).
pub const FRAME_MAX: usize = p2p::OVERHEAD + 250;
/// The ATT MTU a lamp offers (as for the app, PR #1156).
pub const ATT_MTU: u16 = 247;

const ATT_ERROR_RSP: u8 = 0x01;
const ATT_MTU_REQ: u8 = 0x02;
const ATT_MTU_RSP: u8 = 0x03;
const ATT_READ_REQ: u8 = 0x0a;
const ATT_READ_RSP: u8 = 0x0b;
const ATT_WRITE_REQ: u8 = 0x12;
const ATT_WRITE_RSP: u8 = 0x13;
const ATT_NTF: u8 = 0x1b;
const ATT_WRITE_CMD: u8 = 0x52;

/// A buffered stream's next frame: (a mesh frame, its length), once the prefix is in.
pub fn frame_head(buf: &[u8]) -> Option<(bool, usize)> {
    let p = buf.get(..4)?;
    let v = u32::from_be_bytes([p[0], p[1], p[2], p[3]]);
    Some((v & MESH_FLAG != 0, (v & !MESH_FLAG) as usize))
}

/// The player service's handles (the lamp's own; a peer must have the same layout).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Handles {
    pub rx: u16,
    pub tx: u16,
    pub credit: u16,
}

/// The central's GATT client setup.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Setup {
    Idle,
    Mtu,
    Credit,
    SubTx,
    SubCredit,
    Ready,
    Failed,
}

/// What an ATT PDU from the peer meant.
#[derive(Debug, PartialEq, Eq)]
pub enum Rx<'a> {
    None,
    /// Frame bytes (a notification on the peer's TX), for the reassembler.
    Data(&'a [u8]),
    /// The central's setup finished: the link carries frames.
    Up,
    /// The setup failed (an error response or an unexpected credit value): close.
    Failed,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct LinkStats {
    pub frames_tx: u32,
    pub writes: u32,
    pub notifies: u32,
    pub credit_waits: u32,
    pub setup_failed: u32,
}

/// One mesh link's state (at most one per lamp: one BLE connection).
pub struct MeshLink {
    /// This connection carries the mesh.
    pub active: bool,
    pub central: bool,
    pub setup: Setup,
    awaiting: bool,
    pub mtu: u16,
    pub h: Handles,
    /// The peer's credit (central): writes it consumed, and how many may be in flight.
    peer_consumed: u32,
    peer_window: u8,
    sent: u32,
    /// A write request awaits its response (the peer gave no window).
    wr_pending: bool,
    tx: [u8; FRAME_MAX + 4],
    tx_len: usize,
    tx_off: usize,
    pub stats: LinkStats,
}

impl Default for MeshLink {
    fn default() -> Self {
        Self::new()
    }
}

impl MeshLink {
    pub const fn new() -> MeshLink {
        MeshLink {
            active: false,
            central: false,
            setup: Setup::Idle,
            awaiting: false,
            mtu: 0,
            h: Handles { rx: 0, tx: 0, credit: 0 },
            peer_consumed: 0,
            peer_window: 0,
            sent: 0,
            wr_pending: false,
            tx: [0; FRAME_MAX + 4],
            tx_len: 0,
            tx_off: 0,
            stats: LinkStats { frames_tx: 0, writes: 0, notifies: 0, credit_waits: 0, setup_failed: 0 },
        }
    }

    /// The ATT MTU in force (0 until exchanged: the default 23; zero-initialized so the
    /// static stays in .bss).
    pub fn mtu(&self) -> u16 {
        if self.mtu == 0 { 23 } else { self.mtu }
    }

    /// The connection ended.
    pub fn reset(&mut self) {
        let stats = self.stats;
        *self = MeshLink::new();
        self.stats = stats;
    }

    /// This lamp connected as central for a mesh link: set the peer up as a GATT server.
    pub fn start_central(&mut self, h: Handles) {
        self.reset();
        self.active = true;
        self.central = true;
        self.h = h;
        self.setup = Setup::Mtu;
    }

    /// The connected central sent a mesh frame: this connection is a mesh link.
    pub fn start_peripheral(&mut self, h: Handles, mtu: u16) {
        self.reset();
        self.active = true;
        self.h = h;
        self.mtu = mtu.max(23);
        self.setup = Setup::Ready;
    }

    /// The link carries frames.
    pub fn up(&self) -> bool {
        self.active && self.setup == Setup::Ready
    }

    /// A frame can be queued now.
    pub fn ready(&self) -> bool {
        self.up() && self.tx_len == 0
    }

    /// Queue one frame (false if not [`MeshLink::ready`] or too big).
    pub fn queue(&mut self, frame: &[u8]) -> bool {
        if !self.ready() || frame.is_empty() || frame.len() > FRAME_MAX {
            return false;
        }
        self.tx[..4].copy_from_slice(&(frame.len() as u32 | MESH_FLAG).to_be_bytes());
        self.tx[4..4 + frame.len()].copy_from_slice(frame);
        self.tx_len = 4 + frame.len();
        self.tx_off = 0;
        self.stats.frames_tx += 1;
        true
    }

    /// The central's next setup request into `att` (its length; 0 if none is due).
    pub fn poll_setup(&mut self, att: &mut [u8]) -> usize {
        if !self.active || !self.central || self.awaiting || att.len() < 5 {
            return 0;
        }
        let pdu: &[u8] = match self.setup {
            Setup::Mtu => &[ATT_MTU_REQ, ATT_MTU as u8, (ATT_MTU >> 8) as u8],
            Setup::Credit => &[ATT_READ_REQ, self.h.credit as u8, (self.h.credit >> 8) as u8],
            // The CCCD follows each value attribute: enable notifications.
            Setup::SubTx => &[ATT_WRITE_REQ, (self.h.tx + 1) as u8, ((self.h.tx + 1) >> 8) as u8, 1, 0],
            Setup::SubCredit => &[ATT_WRITE_REQ, (self.h.credit + 1) as u8, ((self.h.credit + 1) >> 8) as u8, 1, 0],
            _ => return 0,
        };
        att[..pdu.len()].copy_from_slice(pdu);
        self.awaiting = true;
        pdu.len()
    }

    /// An ATT PDU the peer sent (the central's side: responses and notifications).
    pub fn on_att<'a>(&mut self, op: u8, params: &'a [u8]) -> Rx<'a> {
        if !self.active || !self.central {
            return Rx::None;
        }
        match op {
            ATT_NTF if params.len() >= 2 => {
                let h = u16::from_le_bytes([params[0], params[1]]);
                let v = &params[2..];
                if h == self.h.tx && self.up() {
                    return Rx::Data(v);
                }
                if h == self.h.credit && v.len() >= 5 {
                    self.peer_consumed = u32::from_le_bytes([v[0], v[1], v[2], v[3]]);
                    self.peer_window = v[4];
                }
                Rx::None
            }
            ATT_ERROR_RSP => {
                if self.setup == Setup::Ready && self.wr_pending {
                    // A data write was refused: the link is not what we think it is.
                    self.wr_pending = false;
                }
                self.fail()
            }
            ATT_MTU_RSP if self.setup == Setup::Mtu && params.len() >= 2 => {
                self.mtu = u16::from_le_bytes([params[0], params[1]]).clamp(23, ATT_MTU);
                self.next(Setup::Credit)
            }
            ATT_READ_RSP if self.setup == Setup::Credit => {
                if params.len() != 8 {
                    return self.fail();
                }
                self.peer_consumed = u32::from_le_bytes([params[0], params[1], params[2], params[3]]);
                self.peer_window = params[4];
                self.sent = self.peer_consumed;
                self.next(Setup::SubTx)
            }
            ATT_WRITE_RSP if self.setup == Setup::SubTx => self.next(Setup::SubCredit),
            ATT_WRITE_RSP if self.setup == Setup::SubCredit => {
                self.awaiting = false;
                self.setup = Setup::Ready;
                Rx::Up
            }
            ATT_WRITE_RSP if self.wr_pending => {
                self.wr_pending = false;
                Rx::None
            }
            _ => Rx::None,
        }
    }

    fn next(&mut self, s: Setup) -> Rx<'static> {
        self.awaiting = false;
        self.setup = s;
        Rx::None
    }

    fn fail(&mut self) -> Rx<'static> {
        self.setup = Setup::Failed;
        self.awaiting = false;
        self.stats.setup_failed += 1;
        Rx::Failed
    }

    /// The next chunk of the queued frame as an ATT PDU into `att` (its length; 0 if none
    /// may go now): a write command to the peer's RX (central, within the peer's credit) or
    /// a notification on this lamp's TX (peripheral).
    pub fn poll_tx(&mut self, att: &mut [u8]) -> usize {
        if !self.up() || self.tx_off >= self.tx_len {
            return 0;
        }
        let room = (self.mtu() as usize).saturating_sub(3).min(att.len().saturating_sub(3));
        if room == 0 {
            return 0;
        }
        let (op, handle) = if self.central {
            if self.wr_pending {
                return 0;
            }
            if self.peer_window == 0 {
                // No window (the peer's link is not upgraded yet): one write with response.
                self.wr_pending = true;
                (ATT_WRITE_REQ, self.h.rx)
            } else if self.sent.wrapping_sub(self.peer_consumed) >= self.peer_window as u32 {
                self.stats.credit_waits += 1;
                return 0;
            } else {
                (ATT_WRITE_CMD, self.h.rx)
            }
        } else {
            (ATT_NTF, self.h.tx)
        };
        let end = (self.tx_off + room).min(self.tx_len);
        let n = end - self.tx_off;
        att[0] = op;
        att[1..3].copy_from_slice(&handle.to_le_bytes());
        att[3..3 + n].copy_from_slice(&self.tx[self.tx_off..end]);
        self.tx_off = end;
        if self.central {
            self.sent = self.sent.wrapping_add(1);
            self.stats.writes += 1;
        } else {
            self.stats.notifies += 1;
        }
        if self.tx_off >= self.tx_len {
            self.tx_len = 0;
            self.tx_off = 0;
        }
        3 + n
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const H: Handles = Handles { rx: 0x20, tx: 0x22, credit: 0x25 };

    fn set_up(l: &mut MeshLink, window: u8) {
        let mut att = [0u8; 300];
        l.start_central(H);
        let n = l.poll_setup(&mut att);
        assert_eq!(&att[..n], &[ATT_MTU_REQ, 247, 0]);
        assert_eq!(l.poll_setup(&mut att), 0, "one request at a time");
        assert_eq!(l.on_att(ATT_MTU_RSP, &[200, 0]), Rx::None);
        assert_eq!(l.mtu, 200);
        let n = l.poll_setup(&mut att);
        assert_eq!(&att[..n], &[ATT_READ_REQ, 0x25, 0]);
        assert_eq!(l.on_att(ATT_READ_RSP, &[7, 0, 0, 0, window, 0, 200, 0]), Rx::None);
        let n = l.poll_setup(&mut att);
        assert_eq!(&att[..n], &[ATT_WRITE_REQ, 0x23, 0, 1, 0]);
        assert_eq!(l.on_att(ATT_WRITE_RSP, &[]), Rx::None);
        let n = l.poll_setup(&mut att);
        assert_eq!(&att[..n], &[ATT_WRITE_REQ, 0x26, 0, 1, 0]);
        assert!(!l.ready());
        assert_eq!(l.on_att(ATT_WRITE_RSP, &[]), Rx::Up);
        assert!(l.ready());
    }

    #[test]
    fn frames_are_flagged_and_told_apart_from_app_requests() {
        assert_eq!(frame_head(&[0x80, 0, 1, 0x20, 9]), Some((true, 0x120)));
        assert_eq!(frame_head(&[0, 0, 1, 0x20]), Some((false, 0x120)));
        assert_eq!(frame_head(&[0, 0, 1]), None);
    }

    #[test]
    fn the_central_sets_up_then_writes_within_the_peers_credit() {
        let mut l = MeshLink::new();
        set_up(&mut l, 2);
        let frame = [0xabu8; 280];
        assert!(l.queue(&frame));
        assert!(!l.queue(&frame), "one frame at a time");
        let mut att = [0u8; 300];
        // 284 bytes in 197-byte chunks: 2 writes, both within a window of 2.
        let n = l.poll_tx(&mut att);
        assert_eq!((att[0], u16::from_le_bytes([att[1], att[2]]), n), (ATT_WRITE_CMD, 0x20, 200));
        assert_eq!(frame_head(&att[3..]), Some((true, 280)));
        assert_eq!(l.poll_tx(&mut att), 3 + 284 - 197);
        assert!(l.ready());
        // The window is full until the peer's credit says it consumed them.
        assert!(l.queue(&frame));
        assert_eq!(l.poll_tx(&mut att), 0);
        assert_eq!(l.stats.credit_waits, 1);
        assert_eq!(l.on_att(ATT_NTF, &[0x25, 0, 9, 0, 0, 0, 2, 0, 200, 0]), Rx::None);
        assert_eq!(l.poll_tx(&mut att), 200);
        // The peer's TX notifications are frame bytes.
        assert_eq!(l.on_att(ATT_NTF, &[0x22, 0, 1, 2, 3]), Rx::Data(&[1, 2, 3]));
    }

    #[test]
    fn no_window_means_one_write_with_response_at_a_time() {
        let mut l = MeshLink::new();
        set_up(&mut l, 0);
        assert!(l.queue(&[1u8; 250]));
        let mut att = [0u8; 300];
        let n = l.poll_tx(&mut att);
        assert_eq!((att[0], n > 0), (ATT_WRITE_REQ, true));
        assert_eq!(l.poll_tx(&mut att), 0);
        l.on_att(ATT_WRITE_RSP, &[]);
        let n = l.poll_tx(&mut att);
        assert_eq!((att[0], n > 0), (ATT_WRITE_REQ, true));
    }

    #[test]
    fn a_peer_with_another_layout_fails_the_setup() {
        let mut l = MeshLink::new();
        let mut att = [0u8; 32];
        l.start_central(H);
        l.poll_setup(&mut att);
        l.on_att(ATT_MTU_RSP, &[247, 0]);
        l.poll_setup(&mut att);
        // The handle names another characteristic: its value is not a credit.
        assert_eq!(l.on_att(ATT_READ_RSP, b"Splanc"), Rx::Failed);
        let mut m = MeshLink::new();
        m.start_central(H);
        m.poll_setup(&mut att);
        assert_eq!(m.on_att(ATT_ERROR_RSP, &[ATT_MTU_REQ, 0, 0, 6]), Rx::Failed);
        assert_eq!(m.stats.setup_failed, 1);
    }

    #[test]
    fn the_peripheral_notifies_frames_on_its_tx() {
        let mut l = MeshLink::new();
        l.start_peripheral(H, 247);
        assert!(l.queue(&[5u8; 100]));
        let mut att = [0u8; 300];
        let n = l.poll_tx(&mut att);
        assert_eq!((att[0], u16::from_le_bytes([att[1], att[2]]), n), (ATT_NTF, 0x22, 107));
        assert!(l.ready());
        // A peripheral ignores what only a central gets.
        assert_eq!(l.on_att(ATT_NTF, &[0x22, 0, 1]), Rx::None);
    }
}
