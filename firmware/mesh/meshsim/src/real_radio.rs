//! The firmware's own 802.11 backhaul in the simulator ([`crate::World::real_radio`]).
//!
//! The plain simulated port puts every frame on the air once, for everybody, the moment the
//! mesh sends it. The lamp doesn't: [`WifiP2p`] sends mesh data as one confirmed frame to each
//! live neighbour, one after another, with retries, about one frame per pass of the main loop,
//! and every frame it hears, also one for another lamp, takes one of its 8 receive slots. The
//! two differ most when a whole room answers at once: the plain port with 12 ms passes lost
//! over 100 of 300 answers, two boards answering for 15 lamps none (#2386).
//!
//! So this port runs `wifi_p2p.rs` itself over a [`Radio`] on the simulated air: fan-out,
//! retries, the slow rate, "away", the queues and the receive filter are the firmware's code.
//! [`crate::World::like_boards`] sets the pace that matches those boards (60 LEDs, 60 commands):
//! frames heard per command 147 (boards 152), receive slots missed at the gateway 0.1 to 0.7
//! per command (0.4), last answer 40 to 80 ms earlier in three ways of answering, answers
//! lost 0 to 2 of 300 (0). A board driving many LEDs is slower: set `pass_ms` from its own log.
//!
//! Not modelled: ACK frames take no air of their own (their time is in the sender's gap), and
//! TX power control, the station's own Wi-Fi traffic and link ranging are left out.
use super::*;
use ledmapper_netstack::p2p;
use splanc_mesh::wifi_p2p::{P2pConfig, Radio, TxResult, WifiP2p};

/// SIFS + a legacy ACK, rounded up: how long after a unicast its sender knows.
const ACK_US: i64 = 60;
/// How long one pass goes on sending (mesh_glue.h `kPumpBudgetUs`).
pub const PUMP_US: i64 = 3_000;
/// How often the simulator looks at the radios while they send (the firmware spins).
pub const STEP_US: i64 = 50;

/// The frame a station has armed.
pub(crate) struct Armed {
    pub rate: Rate,
    /// The station whose ACK it waits for.
    pub to: Option<[u8; 6]>,
    pub acked: bool,
    /// When it left the air, once it has.
    pub end: Option<i64>,
}

/// A frame as the MAC hands it up.
pub(crate) struct Heard {
    pub bytes: Vec<u8>,
    pub rssi: i8,
    pub rate: Rate,
    /// Its start on the receiver's clock.
    pub rx_us: i64,
}

pub(crate) fn mac_of(id: NodeId) -> [u8; 6] {
    let mut mac = [0x02, 0x5c, 0, 0, 0, 0];
    mac[4..].copy_from_slice(&id.to_be_bytes());
    mac
}

pub(crate) fn wifi(id: NodeId, mesh_id: u32) -> Box<WifiP2p> {
    let mut cfg = P2pConfig::new(mac_of(id));
    cfg.mesh_id = Some(mesh_id);
    Box::new(WifiP2p::new(cfg, 1))
}

/// Station `index`'s MAC on the simulated air.
pub(crate) struct SimRadio {
    pub air: Air,
    pub index: usize,
}

impl Radio for SimRadio {
    fn tx_idle(&mut self, _now_us: i64) -> bool {
        let m = self.air.0.borrow();
        let s = &m.st[self.index];
        m.now >= s.hold_until && s.armed.as_ref().is_none_or(|a| a.end.is_some_and(|e| m.now >= e))
    }
    fn arm(&mut self, frame: &mut [u8], rate: u8, ack: bool, _retry: bool) -> bool {
        let mut m = self.air.0.borrow_mut();
        let rate = if rate == p2p::RATE_1M { Rate::Dsss1 } else { Rate::Ofdm6 };
        let to = ack.then(|| frame[4..10].try_into().unwrap());
        let (at, i) = (m.now + m.backoff(), self.index);
        m.st[i].armed = Some(Armed { rate, to, acked: false, end: None });
        m.st[i].queue.clear();
        m.st[i].queue.push_back((frame.to_vec(), None, false));
        m.st[i].attempt_us = Some(at);
        true
    }
    fn tx_done(&mut self) -> Option<TxResult> {
        let mut m = self.air.0.borrow_mut();
        let now = m.now;
        let a = m.st[self.index].armed.take_if(|a| a.end.is_some_and(|e| now >= e + if a.to.is_some() { ACK_US } else { 0 }))?;
        Some(if a.to.is_some() && !a.acked { TxResult::AckTimeout } else { TxResult::Ok })
    }
    /// (netstack_transport.cpp `lm_mesh_tx_hold`.) It outlasts the frame by 0.1 ms, and the
    /// firmware's send loop ends when nothing is in the air: about one frame per pass.
    fn hold(&mut self, _now_us: i64, us: u32) {
        let mut m = self.air.0.borrow_mut();
        m.st[self.index].hold_until = m.now + us as i64;
    }
    fn now_us(&mut self) -> Option<i64> {
        let m = self.air.0.borrow();
        Some(m.local(self.index, m.now))
    }
}

/// Hand `w` what its MAC received, with the RX vector the C6 writes.
pub(crate) fn receive(w: &mut WifiP2p, air: &Air, index: usize) {
    let (heard, local, chan) = {
        let mut m = air.0.borrow_mut();
        (core::mem::take(&mut m.st[index].heard), m.local(index, m.now), m.st[index].chan)
    };
    w.set_channel(chan.max(1));
    for h in heard {
        w.clock.anchor(local, local as u32, local);
        let mut v = [0u8; p2p::RXV_LEN];
        v[0] = h.rssi as u8;
        (v[1], v[39]) = match h.rate {
            Rate::Dsss1 => (0, p2p::BB_FORMAT_11B),
            _ => (0xB, p2p::BB_FORMAT_11G),
        };
        v[12..16].copy_from_slice(&(h.rx_us as u32).to_le_bytes());
        v[21] = chan.max(1);
        v[84..86].copy_from_slice(&(h.bytes.len() as u16 + 4).to_le_bytes());
        v[86..88].copy_from_slice(&(h.bytes.len() as u16).to_le_bytes());
        w.on_frame(local, &h.bytes, Some(&v));
    }
}
