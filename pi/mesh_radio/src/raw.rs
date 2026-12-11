//! The radio seam every backhaul here runs over ([`RawRadio`]): portable (no Linux calls),
//! so the IP radio ([`crate::udp`]) and the member ([`crate::bridge`]) build on any host,
//! macOS included (the host player's mesh membership through a gateway fixture).

use std::io;

/// One received 802.11 frame (no FCS).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct RawRx {
    pub len: usize,
    pub rssi_dbm: Option<i8>,
    /// Host receive time (µs since the radio opened), or the radio's TSF when it has one.
    pub rx_us: i64,
}

/// A radio that sends and receives whole 802.11 frames (header included, no FCS).
pub trait RawRadio {
    /// The radio's own MAC (A2 of what it sends).
    fn mac(&self) -> [u8; 6];
    /// Transmit one frame. Errors are the radio refusing it (a full queue is `WouldBlock`).
    fn send(&mut self, frame: &[u8]) -> io::Result<()>;
    /// The next received Splanc frame, without blocking. Radios may hand over other frames;
    /// the backhaul filters.
    fn recv(&mut self, buf: &mut [u8]) -> io::Result<Option<RawRx>>;
    /// TX results the radio learned (acked, not acked) since the last call; (0, 0) when it
    /// cannot tell.
    fn take_tx_status(&mut self) -> (u32, u32) {
        (0, 0)
    }
    /// Per-send records the radio kept (brcmfmac: call time, CPU, completion, ACK).
    fn take_tx_log(&mut self) -> Vec<TxRecord> {
        Vec::new()
    }
    /// The unicast sends whose outcome the radio learned since the last call, as
    /// (destination MAC, acked): what a backhaul's per-neighbour delivery rate is made of.
    /// Radios that cannot tell add nothing.
    fn take_tx_results(&mut self, _out: &mut Vec<([u8; 6], bool)>) {}
    /// Re-read the interface's channel (the AP may have moved). Called now and then by a
    /// long-running node; radios with nothing to re-read ignore it.
    fn retune(&mut self) {}
}

/// One `actframe` send.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct TxRecord {
    pub packet_id: u32,
    /// CLOCK_MONOTONIC (µs) when the call started.
    pub start_us: i64,
    /// Wall time of the vendor-command round trip.
    pub call_us: u32,
    /// CPU time this thread spent in it.
    pub cpu_us: u32,
    /// From the call's start to ACTION_FRAME_COMPLETE (0 if none came).
    pub complete_us: u32,
    /// Event status: 0 = sent (unicast: ACKed), 5 = no ACK; u32::MAX = no event.
    pub status: u32,
    /// The frame's destination (A1).
    pub da: [u8; 6],
}

impl RawRadio for Box<dyn RawRadio> {
    fn mac(&self) -> [u8; 6] {
        (**self).mac()
    }
    fn send(&mut self, frame: &[u8]) -> io::Result<()> {
        (**self).send(frame)
    }
    fn recv(&mut self, buf: &mut [u8]) -> io::Result<Option<RawRx>> {
        (**self).recv(buf)
    }
    fn take_tx_status(&mut self) -> (u32, u32) {
        (**self).take_tx_status()
    }
    fn take_tx_log(&mut self) -> Vec<TxRecord> {
        (**self).take_tx_log()
    }
    fn take_tx_results(&mut self, out: &mut Vec<([u8; 6], bool)>) {
        (**self).take_tx_results(out)
    }
    fn retune(&mut self) {
        (**self).retune()
    }
}
