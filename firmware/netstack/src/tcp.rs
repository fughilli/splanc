//! Minimal heapless TCP/IPv4 client — enough to carry a TLS handshake + a small
//! request/response over the software CCMP data path. One connection, stop-and-wait
//! (a single unacknowledged data segment in flight), fixed buffers, no allocation.
//!
//! The caller frames L2/CCMP/802.11; this module produces and consumes IPv4 packets
//! (IP header + TCP). `Seg` output buffers are the full IP datagram ready for the
//! LLC/SNAP + CCMP encap the driver applies.

const IP_HDR: usize = 20;
const TCP_HDR: usize = 20;
// Receive buffer / max advertised window. ~3 TLS records in flight (see the `rx` field note).
#[cfg(not(feature = "big_windows"))]
const RX_BUF: usize = 4096;
/// `big_windows`: a C6 with RAM to spare (a P4's front end: the P4 holds the LED buffers)
/// takes a bulk transfer (an OTA, a big reply) a window at a time rather than ~4 KB per
/// network-loop round trip: the small windows capped every bulk transfer through a C6 at
/// ~25-30 KB/s (6 min for a P4 package; //pi/hitl/harness:ota_bench, 2026-11-18).
#[cfg(feature = "big_windows")]
const RX_BUF: usize = 12288;
/// Out-of-order ranges we remember (each a [start, end) sequence span whose bytes already
/// sit in `rx` past the in-order data). Holes beyond this many are simply not buffered.
const OOO_MAX: usize = 4;
/// SACK blocks per ACK (3 fits beside nothing else in the 40-byte option space; RFC 2018).
const SACK_BLOCKS: usize = 3;

/// TCP flags.
const FIN: u8 = 0x01;
const SYN: u8 = 0x02;
const RST: u8 = 0x04;
const PSH: u8 = 0x08;
const ACK: u8 = 0x10;

/// Why a connection reached `State::Done` (`TcpConn::done_why`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum DoneWhy {
    None = 0,
    /// The peer stopped ACKing: MAX_RTO_RETRIES retransmit timeouts in a row.
    RtoGiveUp = 1,
    /// The peer's RST.
    PeerRst = 2,
    /// The peer's FIN.
    PeerFin = 3,
    /// We reset it (`abort`).
    Aborted = 4,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum State {
    Closed,
    Listen,   // passive open: waiting for an inbound SYN (server)
    SynSent,  // active open: SYN sent, awaiting SYN-ACK (client)
    SynRcvd,  // passive open: SYN-ACK sent, awaiting the final ACK (server)
    Established,
    FinWait,
    Done,
}

/// Serial-number comparison (RFC 1793/793 modular sequence math): true when `a` is
/// strictly after `b` on the wrapping 32-bit sequence circle. Used to compare TCP
/// sequence numbers where either may have wrapped.
#[inline]
fn seq_gt(a: u32, b: u32) -> bool {
    (a.wrapping_sub(b) as i32) > 0
}
/// `a` at or after `b` on the wrapping sequence circle.
#[inline]
fn seq_geq(a: u32, b: u32) -> bool {
    (a.wrapping_sub(b) as i32) >= 0
}

/// One's-complement Internet checksum over `data` seeded with `sum`.
fn csum(data: &[u8], mut sum: u32) -> u16 {
    let mut i = 0;
    while i + 1 < data.len() {
        sum += ((data[i] as u32) << 8) | data[i + 1] as u32;
        i += 2;
    }
    if i < data.len() {
        sum += (data[i] as u32) << 8;
    }
    while sum >> 16 != 0 {
        sum = (sum & 0xffff) + (sum >> 16);
    }
    !sum as u16
}

/// True if `ip` (one IPv4 datagram, trimmed to its total length) carries a valid IPv4
/// header checksum and a valid TCP checksum over the pseudo-header + segment.
///
/// 802.11 CCMP only protects the hop to the AP and the MAC hands us frames whose
/// integrity we cannot otherwise check (hardware-decrypted frames carry no MIC status
/// we read; RX buffers are DMA'd). Without this, a corrupted segment went straight into
/// the TLS stream and surfaced as a fatal bad_record_mac on a healthy session.
fn rx_checksums_ok(ip: &[u8], ihl: usize) -> bool {
    if csum(&ip[..ihl], 0) != 0 {
        return false;
    }
    let mut sum = 0u32;
    for w in [&ip[12..14], &ip[14..16], &ip[16..18], &ip[18..20]] {
        sum += ((w[0] as u32) << 8) | w[1] as u32;
    }
    sum += 6 + (ip.len() - ihl) as u32; // zero, protocol, TCP length
    csum(&ip[ihl..], sum) == 0
}

/// Per-connection receive/retransmit counters (diagnostics only: no behaviour hangs off
/// them). Surfaced on the player's periodic `[net]` status line so a HITL run can tell
/// TCP loss/reordering from a device that stopped draining its window.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct TcpStats {
    /// Inbound data segments (any sequence).
    pub rx_segs: u32,
    /// Data segments beyond `rcv_nxt` (a gap before them): buffered out of order if they fit.
    pub rx_ooo: u32,
    /// Data segments wholly before `rcv_nxt` (a retransmit of bytes we already had).
    pub rx_dup: u32,
    /// In-order segments only partly accepted (the receive buffer was nearly full).
    pub rx_trunc: u32,
    /// Data segments whose ACK was deferred (`delay_ack`): folded into a later ACK,
    /// a reply segment, or the end-of-pass `ack_flush`.
    pub ack_deferred: u32,
    /// Bare ACKs sent by `ack_flush` (a deferred ACK nothing else carried).
    pub ack_flushed: u32,
    /// ACKs we sent advertising a zero window.
    pub zero_wnd: u32,
    /// Our retransmission timeouts (go-back-N) and dup-ACK fast retransmits.
    pub rto: u32,
    pub fast_rexmit: u32,
    /// Tail-loss probes sent (see `TcpConn::tlp_done`).
    pub tlp: u32,
    /// Segments addressed to this connection whose IP header or TCP checksum failed:
    /// dropped before they reach the stream (the peer retransmits them).
    pub rx_bad_csum: u32,
}

pub struct TcpConn {
    /// Diagnostics counters (see [`TcpStats`]).
    pub stats: TcpStats,
    src: [u8; 4],
    dst: [u8; 4],
    sport: u16,
    dport: u16,
    snd_nxt: u32, // next sequence we'll send
    iss: u32,     // our initial send sequence (telemetry: bytes sent = snd_nxt - iss - 1)
    snd_una: u32, // oldest unacked sequence
    rcv_nxt: u32, // next sequence we expect
    ip_id: u16,
    pub state: State,
    /// Why the connection went `Done` ([`DoneWhy`] as u8; 0 while it hasn't): the device
    /// log's session-close reason when no layer above named one (a peer FIN / RST / gone).
    pub done_why: u8,
    // Received application bytes, delivered to the caller via `take_rx`. Sized to hold several
    // ~1.2 KB TLS records in flight: a 1-record (1600 B) window forced a stop-and-wait cadence
    // (one inbound frame per window round-trip) that capped a wss video stream at ~one frame per
    // loop; a few records in flight lets the WS pump drain a burst per iteration. Kept modest —
    // this is static RAM contended with the resident heapless-BLE host (a bigger bump reintroduced
    // the ATT 0x11 Insufficient-Resource alloc failure during BLE provisioning).
    rx: [u8; RX_BUF],
    rx_len: usize,
    // Largest window we've advertised since the peer last filled us. On a big inbound
    // transfer (a 4096B upload window) rx fills, we advertise window=0, and — because we only
    // ACK on receive — the peer would stall forever. `window_ack()` emits a bare update once
    // the app drains rx and the window re-opens, so the transfer resumes. (Keeps rx small so
    // BLE GATT still has DMA-capable heap under the full-runtime drop-in.)
    last_adv_wnd: u32,
    // True once we've advertised a zero window and the peer hasn't delivered data since.
    // The peer then zero-window-probes with bare segments; we must re-advertise the open
    // window on EVERY probe until data flows again, so a single lost window-update ACK
    // can't wedge a large transfer on a lossy link. Cleared only on data receipt.
    window_closed: bool,
    // Delayed ACK (RFC 1122 4.2.3.2 / RFC 5681 4.2), off unless the app turns it on
    // (`delay_ack`). On a lossy link every frame the device sends costs it a synchronous
    // MAC exchange with software retries, so a bare ACK per inbound segment, plus another
    // per duplicate retransmit, kept its loop busy transmitting while its receive window
    // filled. With it on, an in-order segment's ACK waits for the next segment we send (a
    // reply carries it), every 2nd new segment, or `ack_flush` at the end of the app's
    // pass; duplicates fold into that one ACK too, so a resent burst costs one ACK, and
    // the "always re-ACK" guarantee (see on_ip) still holds once per pass. Out-of-order
    // data, a segment that fills a hole, and a nearly full window still ACK at once.
    pub delay_ack: bool,
    ack_pending: bool,
    ack_segs: u8,
    // Outbound SEND WINDOW (replaces the old stop-and-wait single segment). `snd_buf`
    // holds unacknowledged application bytes; `snd_buf[0]` is sequence `snd_una`. Bytes
    // [0..sent) are in flight (transmitted, unacked); [sent..len) are buffered but not yet
    // on air. Segments stream out up to the peer's advertised window, so replies/streams
    // pipeline (many segments in flight) instead of one-per-RTT — the difference between
    // ~1 msg/RTT and line rate for a 1000-message uniform blast or an LED stream.
    snd_buf: [u8; SND_BUF],
    snd_len: usize,  // buffered unacked bytes
    sent: usize,     // how many of them have been transmitted (in flight)
    // High-water of `sent` since the last ACK: a go-back-N rewind (RTO / fast retransmit)
    // drops `sent` to 0, but bytes past it were still sent once, and a peer that buffered
    // them out of order ACKs past the resent part. Bounds which ACKs are acceptable.
    sent_max: usize,
    peer_wnd: u32,   // peer's advertised receive window (bytes, already scaled)
    // Window-scale shift the peer announced in its SYN (RFC 7323): its later window fields
    // are in units of 2^shift bytes. 0 when it sent none (or we haven't seen its SYN).
    peer_wscale: u8,
    // The peer's SYN carried SACK-permitted, so our ACKs may carry SACK blocks.
    peer_sack: bool,
    // Out-of-order receive reassembly, with NO extra buffer: a segment that lands past a
    // hole (seq > rcv_nxt) but inside our advertised window is copied straight into `rx`
    // at its stream position (rx_len + seq - rcv_nxt), and its [start, end) span recorded
    // here. When the hole fills, the spans now contiguous with rcv_nxt are absorbed into
    // the in-order data. The old receiver DISCARDED such segments, so one lost frame cost
    // the whole window behind it: the sender had to retransmit everything (go-back-N /
    // RTO, 200 ms+ on Linux) — a visible stall then a catch-up burst in a video stream.
    // With these spans (and SACK blocks advertising them), only the hole is resent, ~1 RTT.
    ooo: [(u32, u32); OOO_MAX],
    ooo_n: usize,
    // The span holding the most recently received out-of-order segment: RFC 2018 wants it
    // reported first in the SACK option.
    ooo_recent: (u32, u32),
    // Retransmit timeout for the oldest in-flight data. The stack owns its own RTO; on
    // expiry it goes back-N (rewinds `sent` to 0) so the whole window is resent.
    tx_at_ms: u32,   // clock when the RTO was armed (0 = nothing in flight / disarmed)
    rto_ms: u32,     // current retransmit timeout, doubled on each expiry (capped)
    rto_count: u32,  // consecutive RTO fires with no ACK — a dead-peer detector
    // App-driven "this slot is an actively-serving live session" gate for graceful
    // load-shedding. When true AND we're Established, a SYN from a DIFFERENT peer is
    // fast-REJECTED (RST|ACK) so it retries in ~1-2s instead of hanging to its own connect
    // timeout. The GUARD that keeps this safe: the app arms it ONLY once the WS/handshake is
    // genuinely up and serving, and DISARMS it the instant it begins closing / reclaiming /
    // re-listening (before close_notify). That window is exactly when the SAME client
    // reconnects on a fresh source port for the post-WS cert-trust-page GET — rejecting that
    // reconnect is the e2e regression that reverted the first two attempts (#199/#204). So we
    // reject a busy-slot SYN only while the slot is a live, established, actively-serving
    // session — never while it is closing, idle pre-WS, or transitioning back to LISTEN.
    serving_live: bool,
    // Session takeover (#444). While `serving_live` AND `takeover_ok` (the app's verdict that
    // the live session is IDLE: no client messages for a while, no mapping / debugger pause /
    // video), a SYN from a different peer is not RST-refused: it is silently dropped and
    // latched in `takeover_req`. The app sees the request, closes the idle session cleanly
    // (WS close 4001 + close_notify) and re-LISTENs; the new peer's SYN retransmit (~1 s)
    // then lands on the fresh listener. A busy session still refuses (RST|ACK) as before.
    takeover_ok: bool,
    takeover_req: bool,
    // RTT estimator (Jacobson/Karels, RFC 6298). The fixed 300 ms RTO was ~2 orders too
    // large for the LAN RTT (~ms), so a single lost handshake/cert segment cost a full
    // 300 ms–2 s stall before go-back-N recovered — and under the concurrent-DUT
    // contention that flakes the wss opening handshake, that stall (compounded across a
    // few losses) can push the FIRST connect past the client's ~25 s open_timeout, and
    // can let the 4 s pre-WS wedge-reclaim in netstack_transport.cpp abandon a
    // slow-but-alive handshake. Estimating the RTO from measured RTT (with a conservative
    // floor so a contention RTT spike can't drive spurious retransmits) shrinks the
    // common-case recovery toward ~1 RTT. Fixed-point ×8 for srtt / ×4 for rttvar per the
    // RFC to keep the math integer-only. rtt_valid=false until the first clean sample.
    srtt_8: u32,      // smoothed RTT × 8
    rttvar_4: u32,    // RTT variation × 4
    rtt_seq: u32,     // sequence whose ACK will time an RTT sample
    rtt_at_ms: u32,   // clock when rtt_seq went on air (0 = no sample timing in progress)
    rtt_valid: bool,  // Karn: only a NON-retransmitted segment yields a usable sample
    // Fast-retransmit (RFC 5681) dup-ACK detector. Our receive side already re-ACKs its
    // rcv_nxt on every inbound segment, so a peer that dropped one of our in-flight
    // segments streams duplicate ACKs carrying the same ack number. On the 3rd duplicate
    // we resend from the oldest unacked byte immediately instead of waiting out the RTO —
    // cutting recovery from a whole RTO to ~1 RTT. Only fires with >1 segment in flight
    // (the later segments elicit the dup-ACKs); the tiny handshake flight rarely triggers
    // it, but the cert + streaming phase (led_capture / video_stream / fx_bench) does.
    dup_ack: u32,     // consecutive duplicate ACKs carrying `dup_ack_seq`
    dup_ack_seq: u32, // the ack number those duplicates repeat
    // Tail-loss probe (RFC 8985 §7, simplified): with ONE reply segment in flight (a
    // pong, a texture ack, a small RPC reply) a lost segment produces no dup-ACKs, so
    // only the RTO (>= 120 ms, doubling) recovered it — measured on the rig as 85 RTOs
    // in 5 min of 30 fps video, each a 120-265 ms stall of whatever paces on replies.
    // After PTO = 2*SRTT + the peer's delayed-ACK allowance with no ACK, resend the
    // oldest unacked segment ONCE per flight (without go-back-N); the RTO stays the
    // backstop. Cleared whenever an ACK advances snd_una.
    tlp_done: bool,
    // Loss recovery (RFC 5681 §3.1 loss window / §3.2 fast retransmit): after an RTO or a
    // fast retransmit only ONE segment (the oldest unacked) may be in flight until an ACK
    // advances snd_una. The old go-back-N burst re-sent the whole window back to back —
    // the exact transmit pattern that lost it — so a loss tied to that pattern (the first
    // of two back-to-back frames, lost when the TX queue is re-armed mid-frame) repeated
    // on every RTO until the peer gave up: the device went silent mid-reply, no stall logged.
    in_recovery: bool,
}

const RTO_INITIAL_MS: u32 = 300;
const RTO_MAX_MS: u32 = 2000;
/// Times an unanswered SYN-ACK is sent again: 0.3, 0.9 and 2.1 s after the first, all
/// before the app's 4 s half-open gate frees the slot.
const SYNACK_RESENDS: u32 = 3;
/// Floor for the RTT-estimated RTO. The measured LAN RTT is ~ms; without a floor the
/// computed RTO (SRTT + 4·RTTVAR) would drop into the tens of ms and, under the
/// concurrent-DUT airtime contention that this change targets, fire spurious go-back-N
/// retransmits on packets merely delayed by contention (making the loss worse, not
/// better). 120 ms is comfortably above a jittery contended LAN + tunnel RTT yet still
/// ~2.5× faster than the old fixed 300 ms, so a genuinely lost segment recovers sooner
/// without punishing a slow one. The RFC 6298 floor is 1 s for the internet; a controlled
/// LAN can (and here must) be tighter.
const RTO_MIN_MS: u32 = 120;
/// Tail-loss probe timeout on top of 2*SRTT: a Linux peer delays a pure ACK up to
/// ~40 ms when it has no data to send back, so probing earlier would only resend
/// segments that were merely ACK-delayed.
const TLP_ACK_DELAY_MS: u32 = 40;
/// Duplicate ACKs before fast-retransmit (RFC 5681 §3.2). Three tolerates the one/two
/// dup-ACKs that mere reordering produces without retransmitting.
const DUP_ACK_THRESH: u32 = 3;
/// Give up on a connection after this many consecutive RTOs with no ACK — the peer is
/// gone. With the backoff above that's ~12 s. A single-connection TLS server MUST do
/// this: if a client times out mid-request and vanishes without a clean RST, the server
/// would otherwise stay Established forever, locked out to every reconnect (observed
/// wedging the netstack player under a heavy fx_bench sweep). On give-up we go to Done so
/// the app re-listens; the client's reconnect (it retries ~45 s) then gets in.
const MAX_RTO_RETRIES: u32 = 8;
/// Outbound window buffer: bytes we may have in flight + queued at once. Bounds RAM and
/// the reply/stream burst we can pipeline before an ACK must free space. Kept close to the
/// old single-segment size on purpose — this struct is a static, and every extra byte here
/// is a byte off the contiguous heap that mbedtls's ~8.5KB record buffer must fit into on
/// each new connection (the C6's tight, un-growable Arduino-mbedtls budget). 2KB still lets
/// many small replies coalesce + pipeline (the uniform-blast / LED-stream win) vs stop-and-wait.
#[cfg(not(feature = "big_windows"))]
const SND_BUF: usize = 2048;
#[cfg(feature = "big_windows")]
const SND_BUF: usize = 4096;
/// Max TCP payload per segment (matches the MSS we advertise on SYN).
const SND_MSS: usize = 1400;

/// A produced IP datagram to transmit (borrows the connection's tx scratch).
pub struct Seg<'a>(pub &'a [u8]);

impl TcpConn {
    pub fn new(src: [u8; 4], dst: [u8; 4], sport: u16, dport: u16, iss: u32) -> Self {
        TcpConn {
            stats: TcpStats::default(),
            src, dst, sport, dport,
            snd_nxt: iss, iss, snd_una: iss, rcv_nxt: 0, ip_id: 1,
            state: State::Closed,
            done_why: 0,
            rx: [0; RX_BUF], rx_len: 0,
            last_adv_wnd: 0,
            window_closed: false,
            delay_ack: false, ack_pending: false, ack_segs: 0,
            snd_buf: [0; SND_BUF], snd_len: 0, sent: 0, sent_max: 0, peer_wnd: 0,
            peer_wscale: 0, peer_sack: false,
            ooo: [(0, 0); OOO_MAX], ooo_n: 0, ooo_recent: (0, 0),
            tx_at_ms: 0, rto_ms: RTO_INITIAL_MS, rto_count: 0,
            serving_live: false,
            takeover_ok: false,
            takeover_req: false,
            srtt_8: 0, rttvar_4: 0, rtt_seq: iss, rtt_at_ms: 0, rtt_valid: false,
            dup_ack: 0, dup_ack_seq: 0, tlp_done: false, in_recovery: false,
        }
    }

    /// Arm/disarm graceful load-shedding for the single server slot. The app calls this with
    /// `true` ONLY when the WS/TLS session is genuinely up and actively serving a client, and
    /// with `false` the instant it begins closing / reclaiming / re-listening (i.e. before
    /// `close_notify`). Only while armed AND Established does a SYN from a DIFFERENT peer get
    /// fast-REJECTED (RST|ACK, connection-refused) instead of silently dropped. Never RST a
    /// new SYN while the slot is closing/idle/transitioning — that would reset the SAME
    /// client's legitimate post-WS cert-trust-page reconnect (the reverted #199/#204 e2e
    /// regression). Cleared automatically on `listen()` so a reclaimed slot never sheds.
    pub fn set_serving_live(&mut self, live: bool) {
        self.serving_live = live;
    }

    /// Whether load-shedding is armed (`set_serving_live`).
    pub fn serving_live(&self) -> bool {
        self.serving_live
    }

    /// The bound peer (address, port); all zeros on a listener that hasn't latched one.
    pub fn peer(&self) -> ([u8; 4], u16) {
        (self.dst, self.dport)
    }

    /// Let a new peer take over the live session instead of being refused (the app's verdict
    /// that the session is idle; see `takeover_ok`). Cleared on `listen()`.
    pub fn set_takeover_ok(&mut self, ok: bool) {
        self.takeover_ok = ok;
    }

    /// Whether a new peer asked for the slot since the last call (and clear it).
    pub fn take_takeover_request(&mut self) -> bool {
        core::mem::replace(&mut self.takeover_req, false)
    }

    /// Build the initial SYN into `out`; returns its length. Moves to SynSent.
    pub fn connect(&mut self, out: &mut [u8]) -> usize {
        let n = self.build(SYN, self.snd_nxt, &[], out);
        self.snd_nxt = self.snd_nxt.wrapping_add(1); // SYN consumes a sequence number
        self.state = State::SynSent;
        n
    }

    /// A passive-open listener bound to our `src`/`sport`. The peer (`dst`/`dport`) is
    /// latched from the first inbound SYN; `iss` is our initial send sequence. Drive it
    /// with `on_ip`: an inbound SYN produces a SYN-ACK reply and moves to SynRcvd; the
    /// final ACK moves to Established. Enables the app to be a WSS/TLS server.
    pub fn listen(src: [u8; 4], sport: u16, iss: u32) -> Self {
        let mut c = TcpConn::new(src, [0; 4], sport, 0, iss);
        c.state = State::Listen;
        c
    }

    /// Application data pending delivery; the caller copies then calls `take_rx`.
    pub fn rx_data(&self) -> &[u8] {
        &self.rx[..self.rx_len]
    }
    pub fn take_rx(&mut self) {
        self.take_rx_n(self.rx_len);
    }
    /// Consume only the first `n` received bytes, keeping the rest (TLS/mbedtls reads the
    /// stream incrementally — record header, then body — so a full drain would lose data).
    /// Buffered out-of-order bytes past the in-order data shift down with it.
    pub fn take_rx_n(&mut self, n: usize) {
        let n = n.min(self.rx_len);
        let end = (self.rx_len + self.ooo_extent()).min(RX_BUF);
        self.rx.copy_within(n..end, 0);
        self.rx_len -= n;
    }

    /// Bytes of `rx` past the in-order data that out-of-order spans occupy (0 if none).
    fn ooo_extent(&self) -> usize {
        let mut ext = 0usize;
        for &(_, e) in &self.ooo[..self.ooo_n] {
            ext = ext.max(e.wrapping_sub(self.rcv_nxt) as usize);
        }
        ext
    }

    /// Record an out-of-order span [s, e) (its bytes are already in `rx`), merging it with
    /// any span it overlaps or touches. With every slot taken and no merge possible, the
    /// span is forgotten (its bytes stay unreferenced; the peer resends them).
    fn ooo_insert(&mut self, mut s: u32, mut e: u32) {
        let mut i = 0;
        while i < self.ooo_n {
            let (a, b) = self.ooo[i];
            if !seq_gt(s, b) && !seq_gt(a, e) {
                // Overlapping or adjacent: absorb it and keep scanning.
                if seq_gt(s, a) {
                    s = a;
                }
                if seq_gt(b, e) {
                    e = b;
                }
                self.ooo[i] = self.ooo[self.ooo_n - 1];
                self.ooo_n -= 1;
            } else {
                i += 1;
            }
        }
        if self.ooo_n < OOO_MAX {
            self.ooo[self.ooo_n] = (s, e);
            self.ooo_n += 1;
            self.ooo_recent = (s, e);
        }
    }

    /// Absorb every out-of-order span that the in-order data now reaches (the hole before
    /// it filled): rcv_nxt and rx_len jump over bytes already sitting in `rx`.
    fn ooo_absorb(&mut self) {
        loop {
            let mut hit = false;
            let mut i = 0;
            while i < self.ooo_n {
                let (a, b) = self.ooo[i];
                if !seq_gt(a, self.rcv_nxt) {
                    if seq_gt(b, self.rcv_nxt) {
                        let grow = b.wrapping_sub(self.rcv_nxt) as usize;
                        self.rx_len += grow;
                        self.rcv_nxt = b;
                    }
                    self.ooo[i] = self.ooo[self.ooo_n - 1];
                    self.ooo_n -= 1;
                    hit = true;
                } else {
                    i += 1;
                }
            }
            if !hit {
                return;
            }
        }
    }

    /// Accept a data segment's bytes: trim what we already have, place in-order bytes at
    /// the end of `rx` (absorbing any out-of-order spans that become contiguous), and
    /// buffer out-of-order bytes that fit inside the advertised window at their stream
    /// position. Bytes past the window are dropped (the peer resends them).
    fn accept_data(&mut self, mut seq: u32, mut data: &[u8]) {
        if seq_gt(self.rcv_nxt, seq) {
            let skip = self.rcv_nxt.wrapping_sub(seq) as usize;
            if skip >= data.len() {
                return; // a pure duplicate
            }
            data = &data[skip..];
            seq = self.rcv_nxt;
        }
        let free = RX_BUF - self.rx_len;
        let off = seq.wrapping_sub(self.rcv_nxt) as usize;
        if off >= free {
            return; // beyond our advertised window
        }
        let n = data.len().min(free - off);
        if n < data.len() {
            self.stats.rx_trunc = self.stats.rx_trunc.wrapping_add(1);
        }
        let at = self.rx_len + off;
        self.rx[at..at + n].copy_from_slice(&data[..n]);
        if off == 0 {
            self.rx_len += n;
            self.rcv_nxt = self.rcv_nxt.wrapping_add(n as u32);
            // The peer delivered data, so it has acted on our advertised window —
            // it's no longer blocked/probing on a zero window.
            self.window_closed = false;
            self.ooo_absorb();
        } else {
            self.ooo_insert(seq, seq.wrapping_add(n as u32));
        }
    }

    /// Queue application data into the send window. Copies what fits (bounded by the
    /// free space in `snd_buf`) and returns how many bytes were accepted — the caller
    /// (mbedtls BIO) advances by that, and retries the rest once ACKs free space. Emits
    /// nothing itself; call `pump_tx` to put segments on air.
    pub fn enqueue(&mut self, data: &[u8]) -> usize {
        if self.state != State::Established {
            return 0;
        }
        let room = SND_BUF - self.snd_len;
        let n = data.len().min(room);
        self.snd_buf[self.snd_len..self.snd_len + n].copy_from_slice(&data[..n]);
        self.snd_len += n;
        n
    }

    /// Free space in the send window (bytes a subsequent `enqueue` would accept).
    pub fn tx_room(&self) -> usize {
        SND_BUF - self.snd_len
    }

    /// Bytes still owned by the send side (queued or in flight, not yet ACKed): while any
    /// are, `pump_tx` / `tick` (the send window, the RTO) have work to do.
    pub fn tx_pending(&self) -> bool {
        self.snd_len > 0
    }

    /// Oldest unacked send sequence. Advances when the peer ACKs our data — the real
    /// forward-progress signal a liveness watchdog needs. A saturating stream keeps the
    /// send window near-full (tx_room low) yet snd_una climbs steadily; only a genuinely
    /// silent peer freezes snd_una. Watchdogs must key on THIS, not on window occupancy.
    pub fn snd_una(&self) -> u32 {
        self.snd_una
    }

    /// Next expected receive sequence. Advances when the peer sends us data (e.g. the TLS
    /// ClientHello / handshake flight). Lets a pre-WS watchdog tell a live-but-slow
    /// handshake (rcv_nxt moving) from a truly stalled peer (frozen).
    pub fn rcv_nxt(&self) -> u32 {
        self.rcv_nxt
    }

    /// Put the next in-flight segment on air if the peer's window allows, building it into
    /// `out`. Returns its length, or 0 if nothing to send / the window is full. Call
    /// repeatedly (each loop and after `enqueue`) to stream the window out; arms the RTO
    /// on the first segment of a burst.
    pub fn pump_tx(&mut self, now_ms: u32, out: &mut [u8]) -> usize {
        if self.state != State::Established || self.sent >= self.snd_len {
            return 0; // nothing buffered-but-unsent
        }
        // Don't put more than the peer said it can hold in flight at once. Treat a
        // never-seen window (0 before the first ACK) as one segment to get started.
        let mut wnd = if self.peer_wnd == 0 { SND_MSS as u32 } else { self.peer_wnd };
        if self.in_recovery {
            wnd = wnd.min(SND_MSS as u32); // loss window: the oldest segment alone
        }
        if self.sent as u32 >= wnd {
            return 0; // in-flight bytes already fill the peer's window
        }
        let avail = (wnd as usize - self.sent).min(self.snd_len - self.sent);
        let n = avail.min(SND_MSS);
        if n == 0 {
            return 0;
        }
        let seq = self.snd_una.wrapping_add(self.sent as u32);
        let start = self.sent;
        // Copy the payload out of snd_buf first (build borrows `out`, not self.snd_buf).
        let mut seg = [0u8; SND_MSS];
        seg[..n].copy_from_slice(&self.snd_buf[start..start + n]);
        let len = self.build(PSH | ACK, seq, &seg[..n], out);
        self.sent += n;
        self.sent_max = self.sent_max.max(self.sent);
        self.snd_nxt = self.snd_una.wrapping_add(self.sent as u32);
        let end_seq = self.snd_una.wrapping_add(self.sent as u32);
        if self.tx_at_ms == 0 {
            self.tx_at_ms = now_ms.max(1); // arm the RTO on the first segment in flight
        }
        // Arm ONE outstanding RTT sample (RFC 6298 §3): time the ACK of this segment's last
        // byte, but only when we aren't already timing one AND this is genuinely NEW data —
        // its end sequence advances past the high-water mark we've ever sampled to. That
        // second guard is Karn's algorithm: a go-back-N retransmit (which rewinds `sent`
        // and resends already-sent bytes) leaves `rtt_seq` at the old high-water, so a
        // resent byte can't arm a sample whose ACK we couldn't attribute to the original
        // vs the retransmission. New data beyond it resumes clean sampling.
        if self.rtt_at_ms == 0 && seq_gt(end_seq, self.rtt_seq) {
            self.rtt_seq = end_seq;
            self.rtt_at_ms = now_ms.max(1);
        }
        len
    }

    /// RFC 6298 §2 RTT filter, fed a fresh (non-retransmitted) sample in ms. Maintains
    /// srtt/rttvar in fixed point (×8 / ×4) and recomputes `rto_ms` clamped to the LAN
    /// floor..max window. Called only from the ACK path with a Karn-clean sample.
    fn rtt_update(&mut self, r_ms: u32) {
        let r = r_ms.max(1);
        if !self.rtt_valid {
            // First sample: SRTT = R, RTTVAR = R/2 (RFC 6298 §2.2).
            self.srtt_8 = r * 8;
            self.rttvar_4 = (r / 2) * 4;
            self.rtt_valid = true;
        } else {
            // RTTVAR = 3/4·RTTVAR + 1/4·|SRTT − R|; SRTT = 7/8·SRTT + 1/8·R.
            let srtt = self.srtt_8 / 8;
            let err = srtt.abs_diff(r);
            self.rttvar_4 = self.rttvar_4 - (self.rttvar_4 / 4) + err;
            self.srtt_8 = self.srtt_8 - (self.srtt_8 / 8) + r;
        }
        // RTO = SRTT + max(G, 4·RTTVAR); G (clock granularity) folds into the floor below.
        let rto = self.srtt_8 / 8 + self.rttvar_4; // (rttvar_4/4)*4 = rttvar_4
        self.rto_ms = rto.clamp(RTO_MIN_MS, RTO_MAX_MS);
    }

    /// Send the ACK that `delay_ack` deferred, if no segment has carried it since. The app
    /// calls this at the end of each pass (after its replies went out) and while it spins
    /// on a full send window. Returns the ACK's length, or 0.
    pub fn ack_flush(&mut self, out: &mut [u8]) -> usize {
        if !self.ack_pending || !matches!(self.state, State::Established | State::FinWait) {
            self.ack_pending = false;
            return 0;
        }
        self.stats.ack_flushed = self.stats.ack_flushed.wrapping_add(1);
        let seq = self.snd_nxt;
        self.build(ACK, seq, &[], out)
    }

    /// Emit a bare window-update ACK when the receive window has re-opened since our last
    /// advertisement (the app drained rx). We only ACK on receive, so on a big inbound
    /// transfer that filled rx to window=0 the peer would stall forever waiting for space to
    /// free up. Call this after draining rx (take_rx*). Returns the ACK length, or 0 if there's
    /// nothing worth announcing. Cheap: one bare segment only when the window actually grew.
    pub fn window_ack(&mut self, out: &mut [u8]) -> usize {
        if self.state != State::Established {
            return 0;
        }
        let wnd = (self.rx.len() - self.rx_len) as u32;
        // Announce only a meaningful re-open (avoids an ACK per drained byte).
        if wnd > self.last_adv_wnd && wnd - self.last_adv_wnd >= (self.rx.len() as u32) / 2 {
            let seq = self.snd_nxt;
            return self.build(ACK, seq, &[], out); // build() refreshes last_adv_wnd
        }
        0
    }

    /// Advance the retransmit clock. The stack owns its own RTO: when the single in-flight
    /// segment's timer expires (armed on the first tick after `send`), copy it into `out`
    /// for retransmit and back off (exponential, capped). Returns the segment length, else 0.
    /// The caller drives this once per poll with a millisecond clock — the app never decides
    /// *whether* to retransmit, only supplies the time and carries the bytes.
    pub fn tick(&mut self, now_ms: u32, out: &mut [u8]) -> usize {
        if self.state == State::SynRcvd {
            return self.tick_synack(now_ms, out);
        }
        if self.sent == 0 {
            return 0; // nothing in flight
        }
        if self.tx_at_ms == 0 {
            self.tx_at_ms = now_ms.max(1); // arm on the first tick after a segment went out
            return 0;
        }
        let waited = now_ms.wrapping_sub(self.tx_at_ms);
        if waited < self.rto_ms {
            // Tail-loss probe: one early resend of the oldest unacked segment.
            let pto = if self.rtt_valid {
                (self.srtt_8 / 4).max(2) + TLP_ACK_DELAY_MS
            } else {
                RTO_INITIAL_MS
            };
            if !self.tlp_done && pto < self.rto_ms && waited >= pto {
                self.tlp_done = true;
                self.stats.tlp = self.stats.tlp.wrapping_add(1);
                self.rtt_at_ms = 0; // Karn: the probe makes the in-flight sample ambiguous
                let n = self.sent.min(SND_MSS);
                let mut seg = [0u8; SND_MSS];
                seg[..n].copy_from_slice(&self.snd_buf[..n]);
                return self.build(PSH | ACK, self.snd_una, &seg[..n], out);
            }
            return 0;
        }
        // RTO fired. If the peer has gone silent through too many of these, declare it
        // dead and tear the connection down so the app can re-listen (a single-connection
        // server would otherwise be locked out to reconnects forever).
        self.rto_count += 1;
        self.stats.rto = self.stats.rto.wrapping_add(1);
        if self.rto_count > MAX_RTO_RETRIES {
            self.state = State::Done;
            self.done_why = DoneWhy::RtoGiveUp as u8;
            return 0;
        }
        // Otherwise go back N — rewind the window and resend from the oldest unacked byte.
        // `pump_tx` re-arms the RTO timer as the first resent segment goes out.
        self.rto_ms = (self.rto_ms.saturating_mul(2)).min(RTO_MAX_MS);
        // Karn's algorithm: abandon any RTT sample in flight — its ACK could be for the
        // original OR this retransmission, so it's unusable. `rtt_seq` stays at the old
        // high-water so pump_tx won't re-arm on the resent (already-sent) bytes; a clean
        // sample resumes only once NEW data advances past it.
        self.rtt_at_ms = 0;
        // A dup-ACK-driven partial-recovery counter is stale once we go back N.
        self.dup_ack = 0;
        self.sent = 0;
        self.snd_nxt = self.snd_una;
        self.tx_at_ms = 0;
        self.in_recovery = true;
        self.pump_tx(now_ms, out)
    }

    /// Resend our SYN-ACK while the handshake's final ACK is missing. A lost SYN-ACK
    /// otherwise holds the slot until the app's half-open gate (4 s), and every other
    /// client's SYN is dropped meanwhile. A client still waiting completes the handshake;
    /// one that gave up answers with a RST, which frees the slot at once.
    fn tick_synack(&mut self, now_ms: u32, out: &mut [u8]) -> usize {
        if self.tx_at_ms == 0 {
            self.tx_at_ms = now_ms.max(1);
            return 0;
        }
        if self.rto_count >= SYNACK_RESENDS
            || now_ms.wrapping_sub(self.tx_at_ms) < RTO_INITIAL_MS << self.rto_count
        {
            return 0;
        }
        self.rto_count += 1;
        self.stats.rto = self.stats.rto.wrapping_add(1);
        self.tx_at_ms = now_ms.max(1);
        self.build(SYN | ACK, self.snd_nxt.wrapping_sub(1), &[], out)
    }

    /// Begin an active close: send FIN|ACK. Returns its length.
    pub fn close(&mut self, out: &mut [u8]) -> usize {
        if self.state != State::Established {
            return 0;
        }
        let n = self.build(FIN | ACK, self.snd_nxt, &[], out);
        self.snd_nxt = self.snd_nxt.wrapping_add(1);
        self.state = State::FinWait;
        n
    }

    /// Abort the connection: an RST|ACK to the peer (RFC 793 ABORT), then Done. For
    /// the server reclaiming its one slot from a peer that holds it without
    /// talking (a browser's preconnected socket idles after the TLS handshake).
    /// Abandoning it silently leaves the peer's socket looking alive, so the
    /// browser later sends its request into a dead connection, gets the
    /// listener's stale-segment RST, and resends; Chrome gives up after a few of
    /// those (ERR_TOO_MANY_RETRIES). An RST while it is still idle fails the
    /// browser's liveness check on the pooled socket, so it opens a fresh one
    /// instead. Returns the RST's length; 0 when there is no peer to reset.
    /// Reclaim telemetry, in payload bytes since the handshake: (acked by the peer, our
    /// snd_nxt = where an abort RST sits, highest ever sent). Compare with the peer's
    /// tcpi_bytes_received: an RST is accepted only at exactly its rcv_nxt.
    pub fn seq_diag(&self) -> [u32; 3] {
        let base = self.iss.wrapping_add(1); // the SYN(-ACK) consumed iss
        let hi = self.snd_una.wrapping_add(self.sent_max as u32);
        [
            self.snd_una.wrapping_sub(base),
            self.snd_nxt.wrapping_sub(base),
            hi.wrapping_sub(base),
        ]
    }

    pub fn abort(&mut self, out: &mut [u8]) -> usize {
        match self.state {
            State::SynRcvd | State::Established | State::FinWait => {
                let n = self.build(RST | ACK, self.snd_nxt, &[], out);
                self.state = State::Done;
                self.done_why = DoneWhy::Aborted as u8;
                n
            }
            _ => 0,
        }
    }

    /// Process an inbound IPv4 datagram. Returns the length of any reply to send in
    /// `out` (an ACK, or nothing = 0). Updates state and buffers received data.
    /// `now_ms` is the arrival time (the caller's millis()), used to time the RTT
    /// sample and re-arm the RTO on a fast retransmit.
    pub fn on_ip(&mut self, now_ms: u32, ip: &[u8], out: &mut [u8]) -> usize {
        if ip.len() < IP_HDR + TCP_HDR || ip[9] != 6 {
            return 0; // not TCP
        }
        let ihl = ((ip[0] & 0x0f) as usize) * 4;
        if ihl < IP_HDR || ip.len() < ihl + TCP_HDR {
            return 0; // malformed header length
        }
        // Must be addressed to us on our port.
        if ip[16..20] != self.src {
            return 0;
        }
        let tcp = &ip[ihl..];
        let sport = ((tcp[0] as u16) << 8) | tcp[1] as u16;
        let dport = ((tcp[2] as u16) << 8) | tcp[3] as u16;
        if dport != self.sport {
            return 0;
        }
        if !rx_checksums_ok(ip, ihl) {
            self.stats.rx_bad_csum = self.stats.rx_bad_csum.wrapping_add(1);
            return 0;
        }
        let data_off = ((tcp[12] >> 4) as usize) * 4;
        if data_off < TCP_HDR || data_off > tcp.len() {
            return 0; // malformed data offset
        }
        // A Listener latches its peer from the first SYN; every other state requires the
        // already-bound peer to match.
        if self.state != State::Listen && (ip[12..16] != self.dst || sport != self.dport) {
            // A DIFFERENT peer while the single slot is busy. Graceful load-shedding: if it's
            // a fresh SYN (a new client, or the same client reconnecting on a new source
            // port) AND we are an actively-serving live session, fast-REJECT with RST|ACK
            // (connection-refused) so it retries in ~1-2s instead of stranding until its own
            // connect timeout (~8s). Measured: silently dropping 24 concurrent handshakes
            // gives {ok:3, rejected:0, timeout:21} — the timeouts are the graceless failure.
            //
            // GUARD (load-bearing — the reverted #199/#204 regression): reject ONLY while
            // `serving_live` is armed, which the app does exclusively when the WS/TLS session
            // is up and serving, and disarms the instant it begins closing / reclaiming /
            // re-listening. That closing/transition window is precisely when the SAME client
            // reconnects on a fresh source port for the post-WS cert-trust-page GET; rejecting
            // that reconnect was the hard e2e failure. So we never RST a new SYN when the slot
            // is closing (FinWait), idle pre-WS (Established but not yet serving), latching
            // (SynRcvd), or transitioning to LISTEN — only when it is a live, established,
            // actively-serving session. Non-SYN stray segments stay silently dropped here
            // (RST-ing those could disturb an unrelated live connection on that host).
            let f = tcp[13];
            if self.state == State::Established
                && self.serving_live
                && f & SYN != 0
                && f & ACK == 0
            {
                if self.takeover_ok {
                    // Idle session: the newcomer gets it. Drop this SYN (no RST: the peer
                    // retransmits it in ~1 s) and tell the app, which closes the idle
                    // session and re-LISTENs before that retransmit arrives.
                    self.takeover_req = true;
                    return 0;
                }
                let s = u32::from_be_bytes([tcp[4], tcp[5], tcp[6], tcp[7]]);
                return self.build_rst_to(&ip[12..16], sport, 0, Some(s.wrapping_add(1)), out);
            }
            return 0;
        }
        let seq = u32::from_be_bytes([tcp[4], tcp[5], tcp[6], tcp[7]]);
        let ack = u32::from_be_bytes([tcp[8], tcp[9], tcp[10], tcp[11]]);
        let flags = tcp[13];
        let payload = &tcp[data_off..];

        if flags & RST != 0 {
            // RFC 793: resets reaching LISTEN are ignored. A delayed reset
            // from an abandoned connection must not tear down the new listener.
            if self.state == State::Listen {
                return 0;
            }
            self.state = State::Done;
            self.done_why = DoneWhy::PeerRst as u8;
            return 0;
        }

        // Process an ACK against the send window: free acknowledged bytes from snd_buf,
        // advance snd_una, refresh the peer's advertised receive window, and re-arm the RTO
        // (a fresh timer for whatever remains in flight). SYN/FIN consume a sequence but
        // aren't in snd_buf; snd_len is 0 then, so no data bytes are removed.
        if flags & ACK != 0 {
            let acked = ack.wrapping_sub(self.snd_una);
            let unacked = self.snd_nxt.wrapping_sub(self.snd_una).max(self.sent_max as u32);
            if acked > 0 && acked <= unacked {
                let data_acked = (acked as usize).min(self.snd_len);
                if data_acked > 0 {
                    self.snd_buf.copy_within(data_acked..self.snd_len, 0);
                    self.snd_len -= data_acked;
                    self.sent = self.sent.saturating_sub(data_acked);
                    self.sent_max = self.sent_max.saturating_sub(data_acked);
                }
                // RTT sample (Karn-clean): if this ACK covers the byte we were timing, feed
                // the estimator and let it own the RTO. rtt_seq only advances past new data
                // (see pump_tx), and go-back-N invalidates the timing, so a sample here is
                // always for an original (never-retransmitted) transmission.
                if self.rtt_at_ms != 0 && seq_geq(ack, self.rtt_seq) {
                    let r = now_ms.wrapping_sub(self.rtt_at_ms);
                    // Drop an implausible sample: a real wss RTT is far under this ceiling,
                    // so a huge value means a backwards/skewed clock (now_ms < rtt_at_ms
                    // wrapping u32). Feeding it would poison the estimator and overflow the
                    // fixed-point srtt (r*8). Discard it (keep the current estimate); the
                    // next clean ACK re-samples.
                    if r <= 60_000 {
                        self.rtt_update(r);
                    }
                    self.rtt_at_ms = 0;
                } else if !self.rtt_valid {
                    self.rto_ms = RTO_INITIAL_MS; // no estimate yet — the fixed default
                }
                self.snd_una = ack;
                if seq_gt(ack, self.snd_nxt) {
                    // The peer had bytes past a go-back-N rewind point: skip resending them.
                    self.snd_nxt = ack;
                }
                self.rto_count = 0; // peer is alive — reset the dead-peer counter
                self.tlp_done = false; // a fresh flight may probe again
                self.in_recovery = false; // the resent segment got through: open up again
                self.tx_at_ms = 0; // re-armed by pump_tx/tick if data is still in flight
                self.dup_ack = 0; // forward progress clears the dup-ACK run
            } else if acked == 0
                && payload.is_empty()
                && flags & (SYN | FIN) == 0
                && self.sent > 0
            {
                // A pure DUPLICATE ACK: same ack number, no new data, while we still have
                // unacked data in flight. The peer emits one per out-of-order segment it
                // receives past a gap, so a run of them means a segment of ours was
                // dropped. On the DUP_ACK_THRESH'th, fast-retransmit (RFC 5681 §3.2) the
                // oldest unacked byte NOW instead of waiting out the RTO — recovery in ~1
                // RTT rather than RTO_MIN..RTO_MAX. Go-back-N: rewind `sent` and let
                // pump_tx resend from snd_una; the RTO keeps running as the backstop. We do
                // NOT alter the estimated rto_ms (a fast-retransmit isn't an RTO timeout).
                if ack == self.dup_ack_seq {
                    self.dup_ack += 1;
                } else {
                    self.dup_ack_seq = ack;
                    self.dup_ack = 1;
                }
                if self.dup_ack == DUP_ACK_THRESH {
                    self.stats.fast_rexmit = self.stats.fast_rexmit.wrapping_add(1);
                    self.peer_wnd = self.scaled_wnd(tcp, flags);
                    self.rtt_at_ms = 0; // the resend is a retransmission — no RTT sample off it
                    self.sent = 0;
                    self.snd_nxt = self.snd_una;
                    self.tx_at_ms = 0;
                    self.in_recovery = true;
                    return self.pump_tx(now_ms, out);
                }
            }
            // Peer's advertised receive window, scaled by the shift it announced in its SYN.
            self.peer_wnd = self.scaled_wnd(tcp, flags);
        }

        match self.state {
            State::Listen => {
                // Passive open: an inbound SYN latches the peer and gets a SYN-ACK.
                if flags & SYN != 0 && flags & ACK == 0 {
                    self.dst.copy_from_slice(&ip[12..16]);
                    self.dport = sport;
                    self.parse_syn_options(&tcp[TCP_HDR..data_off.min(tcp.len())]);
                    self.rcv_nxt = seq.wrapping_add(1);
                    let n = self.build(SYN | ACK, self.snd_nxt, &[], out);
                    self.snd_nxt = self.snd_nxt.wrapping_add(1); // SYN-ACK's SYN consumes a seq
                    self.state = State::SynRcvd;
                    return n;
                }
                // RFC 793: a non-SYN segment reaching a LISTEN socket MUST be reset. The
                // load-bearing case: after we reclaim a wedged slot (ns_tcp_listen swaps the
                // conn to a fresh LISTEN — the handshake/peer-gone reclaim gates in
                // netstack_transport.cpp), the ABANDONED client still thinks it's Established
                // and keeps retransmitting its ACK/handshake data. The old code returned 0
                // here — silently dropping it — so that client got no signal and hung until
                // its OWN connect/open timeout, the dominant residual "timed out during
                // opening handshake" HITL flake (tls_churn, which abandons handshake losers,
                // hit it hardest). RST it instead: the stale peer tears down and reconnects
                // sub-second. A legitimate new client only ever sends a SYN (handled above),
                // so its connects/retries are NEVER reset — this is why the LISTEN-state RST
                // is safe even for the same-client post-WS reconnect (which arrives as a
                // fresh SYN and latches normally). Per RFC: ACK present -> SEQ=SEG.ACK, bare
                // RST; else RST|ACK with ACK=SEG.SEQ+SEG.LEN so the peer accepts it.
                if flags & ACK != 0 {
                    return self.build_rst_to(&ip[12..16], sport, ack, None, out);
                }
                let seg_len = payload.len() as u32 + if flags & (SYN | FIN) != 0 { 1 } else { 0 };
                self.build_rst_to(&ip[12..16], sport, 0, Some(seq.wrapping_add(seg_len)), out)
            }
            State::SynRcvd => {
                // A retransmitted SYN (our SYN-ACK was lost) → resend the SYN-ACK.
                if flags & SYN != 0 && flags & ACK == 0 {
                    return self.build(SYN | ACK, self.snd_nxt.wrapping_sub(1), &[], out);
                }
                // The final ACK completes the 3-way handshake.
                if flags & ACK != 0 && ack == self.snd_nxt {
                    self.state = State::Established;
                    self.tx_at_ms = 0; // the data timer starts afresh
                    self.rto_count = 0;
                }
                // The client often piggybacks its first data (e.g. TLS ClientHello) here.
                if !payload.is_empty() && seq == self.rcv_nxt {
                    let n = payload.len().min(self.rx.len() - self.rx_len);
                    self.rx[self.rx_len..self.rx_len + n].copy_from_slice(&payload[..n]);
                    self.rx_len += n;
                    self.rcv_nxt = self.rcv_nxt.wrapping_add(n as u32);
                    return self.build(ACK, self.snd_nxt, &[], out);
                }
                0
            }
            State::SynSent => {
                if flags & SYN != 0 && flags & ACK != 0 {
                    self.parse_syn_options(&tcp[TCP_HDR..data_off.min(tcp.len())]);
                    self.rcv_nxt = seq.wrapping_add(1); // SYN consumes a sequence
                    self.state = State::Established;
                    return self.build(ACK, self.snd_nxt, &[], out);
                }
                0
            }
            State::Established | State::FinWait => {
                let mut reply = 0;
                if !payload.is_empty() {
                    self.stats.rx_segs = self.stats.rx_segs.wrapping_add(1);
                    let ooo = seq_gt(seq, self.rcv_nxt);
                    let dup = !ooo && !seq_gt(seq.wrapping_add(payload.len() as u32), self.rcv_nxt);
                    let had_holes = self.ooo_n > 0;
                    if ooo {
                        self.stats.rx_ooo = self.stats.rx_ooo.wrapping_add(1);
                    } else if dup {
                        self.stats.rx_dup = self.stats.rx_dup.wrapping_add(1);
                    }
                    // In-order bytes extend rx; out-of-order ones inside the window are
                    // buffered at their position (and SACKed) instead of discarded.
                    self.accept_data(seq, payload);
                    // ALWAYS ACK a data segment — whether we accepted it, dropped it at a
                    // zero window, or it's a pure duplicate/retransmit of bytes we already
                    // took. A peer retransmits precisely because our earlier ACK was lost;
                    // on a lossy link the old "ACK only in-order data once" wedges forever
                    // (a single dropped ACK => the peer resends that segment for good, and
                    // we never re-ACK it because rcv_nxt has moved past it). Re-ACKing our
                    // true rcv_nxt on every retransmit lets the peer resync and advance.
                    // (Observed stalling a multi-record upload mid-first-chunk on silicon.)
                    // With `delay_ack` that ACK may wait for the end of the app's pass (see
                    // the field), never longer.
                    let new_seg = !dup && !ooo;
                    let free = self.rx.len() - self.rx_len;
                    let at_once = !self.delay_ack
                        || ooo
                        || had_holes
                        || free < SND_MSS
                        || (new_seg && self.ack_segs >= 1);
                    if at_once {
                        reply = self.build(ACK, self.snd_nxt, &[], out);
                    } else {
                        self.ack_pending = true;
                        if new_seg {
                            self.ack_segs += 1;
                        }
                        self.stats.ack_deferred = self.stats.ack_deferred.wrapping_add(1);
                    }
                } else if self.window_closed && self.rx.len() - self.rx_len > 0 {
                    // A bare zero-window probe, and our window has since re-opened (the app
                    // drained rx). Re-advertise it. We keep answering probes until the peer
                    // sends data (which clears window_closed), so a lost window-update ACK
                    // can't deadlock the transfer.
                    reply = self.build(ACK, self.snd_nxt, &[], out);
                }
                if flags & FIN != 0 && seq.wrapping_add(payload.len() as u32) == self.rcv_nxt {
                    self.rcv_nxt = self.rcv_nxt.wrapping_add(1); // FIN consumes a seq
                    reply = self.build(ACK, self.snd_nxt, &[], out);
                    self.state = State::Done;
                    self.done_why = DoneWhy::PeerFin as u8;
                }
                reply
            }
            _ => 0,
        }
    }

    /// Learn the peer's SYN options: its window-scale shift (RFC 7323; capped at 14) and
    /// SACK-permitted (RFC 2018). Malformed option lists stop the scan, keeping defaults.
    fn parse_syn_options(&mut self, opts: &[u8]) {
        self.peer_wscale = 0;
        self.peer_sack = false;
        let mut i = 0;
        while i < opts.len() {
            match opts[i] {
                0 => break, // end of options
                1 => i += 1, // NOP
                kind => {
                    if i + 1 >= opts.len() || opts[i + 1] < 2 || i + opts[i + 1] as usize > opts.len() {
                        break;
                    }
                    let len = opts[i + 1] as usize;
                    if kind == 3 && len == 3 {
                        self.peer_wscale = opts[i + 2].min(14);
                    } else if kind == 4 && len == 2 {
                        self.peer_sack = true;
                    }
                    i += len;
                }
            }
        }
    }

    /// The peer's advertised window in bytes: the raw field, shifted by its window-scale
    /// (a SYN's own window is never scaled). Reading the field raw (as this stack used to)
    /// under-read a Linux peer's window ~128x once scaling was negotiated.
    fn scaled_wnd(&self, tcp: &[u8], flags: u8) -> u32 {
        let raw = ((tcp[14] as u32) << 8) | tcp[15] as u32;
        if flags & SYN != 0 {
            raw
        } else {
            raw << self.peer_wscale
        }
    }

    /// Build an IPv4 + TCP segment with `flags`, sequence `seq`, and `data`. SYN-bearing
    /// segments (SYN, SYN-ACK) carry a 4-byte MSS option — a bare optionless SYN-ACK is
    /// rejected/undeliverable by some peers and middleboxes, stalling the data phase.
    /// A pure ACK carries SACK blocks for the buffered out-of-order spans (when the peer
    /// permitted SACK), the span with the newest segment first.
    fn build(&mut self, flags: u8, seq: u32, data: &[u8], out: &mut [u8]) -> usize {
        let mut sack = [(0u32, 0u32); SACK_BLOCKS];
        let mut nsack = 0;
        if flags == ACK && data.is_empty() && self.peer_sack && self.ooo_n > 0 {
            let recent = self.ooo_recent;
            if self.ooo[..self.ooo_n].contains(&recent) {
                sack[0] = recent;
                nsack = 1;
            }
            for &r in &self.ooo[..self.ooo_n] {
                if nsack < SACK_BLOCKS && r != recent {
                    sack[nsack] = r;
                    nsack += 1;
                }
            }
        }
        let opt_len = if flags & SYN != 0 {
            12
        } else if nsack > 0 {
            4 + 8 * nsack // NOP NOP kind len + blocks
        } else {
            0
        };
        let total = IP_HDR + TCP_HDR + opt_len + data.len();
        // IPv4 header.
        out[0] = 0x45;
        out[1] = 0;
        out[2..4].copy_from_slice(&(total as u16).to_be_bytes());
        out[4..6].copy_from_slice(&self.ip_id.to_be_bytes());
        self.ip_id = self.ip_id.wrapping_add(1);
        out[6] = 0x40; // DF
        out[7] = 0;
        out[8] = 64; // TTL
        out[9] = 6; // TCP
        out[10] = 0;
        out[11] = 0;
        out[12..16].copy_from_slice(&self.src);
        out[16..20].copy_from_slice(&self.dst);
        let ipc = csum(&out[..IP_HDR], 0);
        out[10..12].copy_from_slice(&ipc.to_be_bytes());
        // TCP header.
        let t = &mut out[IP_HDR..];
        t[0..2].copy_from_slice(&self.sport.to_be_bytes());
        t[2..4].copy_from_slice(&self.dport.to_be_bytes());
        t[4..8].copy_from_slice(&seq.to_be_bytes());
        t[8..12].copy_from_slice(&self.rcv_nxt.to_be_bytes());
        if flags & ACK != 0 {
            self.ack_pending = false; // this segment acknowledges everything received
            self.ack_segs = 0;
        }
        t[12] = (((TCP_HDR + opt_len) / 4) as u8) << 4; // data offset in 32-bit words
        t[13] = flags;
        // Advertise the free receive-buffer space (never more than we can hold).
        let win = (self.rx.len() - self.rx_len).min(0xffff) as u16;
        self.last_adv_wnd = win as u32;  // remember it so window_ack() can spot a re-open
        if win == 0 {
            self.stats.zero_wnd = self.stats.zero_wnd.wrapping_add(1);
            self.window_closed = true; // peer will zero-window-probe until we re-advertise
        }
        t[14..16].copy_from_slice(&win.to_be_bytes());
        t[16] = 0;
        t[17] = 0;
        t[18..20].copy_from_slice(&0u16.to_be_bytes()); // urgent
        if flags & SYN != 0 {
            // A standard SYN/SYN-ACK option set so the rig's conntrack doesn't mark our
            // data INVALID: MSS(1400) + SACK-permitted + window-scale(0) + NOP padding.
            let o = &mut t[20..32];
            o[0] = 2; o[1] = 4; o[2..4].copy_from_slice(&1400u16.to_be_bytes()); // MSS
            o[4] = 4; o[5] = 2; // SACK-permitted
            o[6] = 3; o[7] = 3; o[8] = 0; // window scale, shift 0
            o[9] = 1; o[10] = 1; o[11] = 1; // NOP padding to 4-byte boundary
        } else if nsack > 0 {
            let o = &mut t[20..20 + opt_len];
            o[0] = 1;
            o[1] = 1;
            o[2] = 5; // SACK
            o[3] = (2 + 8 * nsack) as u8;
            for (k, &(a, b)) in sack[..nsack].iter().enumerate() {
                o[4 + 8 * k..8 + 8 * k].copy_from_slice(&a.to_be_bytes());
                o[8 + 8 * k..12 + 8 * k].copy_from_slice(&b.to_be_bytes());
            }
        }
        t[TCP_HDR + opt_len..TCP_HDR + opt_len + data.len()].copy_from_slice(data);
        // TCP checksum over the pseudo-header + segment.
        let seg_len = TCP_HDR + opt_len + data.len();
        let mut pseudo = [0u8; 12];
        pseudo[0..4].copy_from_slice(&self.src);
        pseudo[4..8].copy_from_slice(&self.dst);
        pseudo[8] = 0;
        pseudo[9] = 6;
        pseudo[10..12].copy_from_slice(&(seg_len as u16).to_be_bytes());
        let mut sum = 0u32;
        let mut i = 0;
        while i + 1 < pseudo.len() {
            sum += ((pseudo[i] as u32) << 8) | pseudo[i + 1] as u32;
            i += 2;
        }
        let tc = csum(&out[IP_HDR..IP_HDR + seg_len], sum);
        out[IP_HDR + 16..IP_HDR + 18].copy_from_slice(&tc.to_be_bytes());
        total
    }

    /// Build a bare RST addressed straight to `dst_ip:dport` (the source of an offending
    /// segment), sequence `seq`; if `ack` is `Some`, set ACK + the ack field (RST|ACK).
    /// Unlike `build`, this does NOT read `self.dst`/`self.dport` — a fresh LISTEN socket
    /// hasn't latched a peer, and a busy-slot reject targets a peer that isn't `self`'s — so
    /// it addresses the reply back at the offending segment's source. No options, no payload.
    fn build_rst_to(
        &mut self,
        dst_ip: &[u8],
        dport: u16,
        seq: u32,
        ack: Option<u32>,
        out: &mut [u8],
    ) -> usize {
        let seg_len = TCP_HDR;
        let total = IP_HDR + seg_len;
        out[0] = 0x45;
        out[1] = 0;
        out[2..4].copy_from_slice(&(total as u16).to_be_bytes());
        out[4..6].copy_from_slice(&self.ip_id.to_be_bytes());
        self.ip_id = self.ip_id.wrapping_add(1);
        out[6] = 0x40; // DF
        out[7] = 0;
        out[8] = 64; // TTL
        out[9] = 6; // TCP
        out[10] = 0;
        out[11] = 0;
        out[12..16].copy_from_slice(&self.src);
        out[16..20].copy_from_slice(&dst_ip[..4]);
        let ipc = csum(&out[..IP_HDR], 0);
        out[10..12].copy_from_slice(&ipc.to_be_bytes());
        let t = &mut out[IP_HDR..IP_HDR + TCP_HDR];
        t[0..2].copy_from_slice(&self.sport.to_be_bytes());
        t[2..4].copy_from_slice(&dport.to_be_bytes());
        t[4..8].copy_from_slice(&seq.to_be_bytes());
        let flags = match ack {
            Some(a) => {
                t[8..12].copy_from_slice(&a.to_be_bytes());
                RST | ACK
            }
            None => {
                t[8..12].copy_from_slice(&0u32.to_be_bytes());
                RST
            }
        };
        t[12] = ((TCP_HDR / 4) as u8) << 4;
        t[13] = flags;
        t[14..16].copy_from_slice(&0u16.to_be_bytes()); // window 0 on a RST
        t[16] = 0;
        t[17] = 0;
        t[18..20].copy_from_slice(&0u16.to_be_bytes());
        let mut pseudo = [0u8; 12];
        pseudo[0..4].copy_from_slice(&self.src);
        pseudo[4..8].copy_from_slice(&dst_ip[..4]);
        pseudo[8] = 0;
        pseudo[9] = 6;
        pseudo[10..12].copy_from_slice(&(seg_len as u16).to_be_bytes());
        let mut sum = 0u32;
        let mut i = 0;
        while i + 1 < pseudo.len() {
            sum += ((pseudo[i] as u32) << 8) | pseudo[i + 1] as u32;
            i += 2;
        }
        let tc = csum(&out[IP_HDR..IP_HDR + seg_len], sum);
        out[IP_HDR + 16..IP_HDR + 18].copy_from_slice(&tc.to_be_bytes());
        total
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Loopback two TcpConns through each other to exercise the handshake + data.
    #[test]
    fn handshake_and_echo() {
        let a_ip = [10, 0, 0, 1];
        let b_ip = [10, 0, 0, 2];
        let mut a = TcpConn::new(a_ip, b_ip, 5000, 80, 1000);
        let mut b = TcpConn::new(b_ip, a_ip, 80, 5000, 9000);
        // B behaves as a passive peer we drive by hand via on_ip.
        let mut buf = [0u8; 1600];
        let mut buf2 = [0u8; 1600];

        // A: SYN -> B
        let n = a.connect(&mut buf);
        // B is Closed; simulate a server: craft SYN-ACK by hand isn't trivial, so
        // instead just verify A builds a valid SYN and transitions.
        assert_eq!(a.state, State::SynSent);
        assert!(n >= IP_HDR + TCP_HDR);
        // Feed a synthetic SYN-ACK back to A.
        let synack = b.synack_for(&buf[..n], &mut buf2);
        let r = a.on_ip(1, &buf2[..synack], &mut buf);
        assert_eq!(a.state, State::Established);
        assert!(r >= IP_HDR + TCP_HDR); // A ACKs
    }

    // Full passive-open: a listener completes the 3-way handshake with an active client
    // and exchanges data (the server path the WSS/TLS endpoint needs).
    #[test]
    fn passive_open_and_data() {
        let cli_ip = [10, 0, 0, 1];
        let srv_ip = [10, 0, 0, 2];
        let mut cli = TcpConn::new(cli_ip, srv_ip, 5000, 443, 1000);
        let mut srv = TcpConn::listen(srv_ip, 443, 9000);
        let mut a = [0u8; 1600];
        let mut b = [0u8; 1600];

        let n = cli.connect(&mut a); // client SYN
        let r = srv.on_ip(1, &a[..n], &mut b); // server latches peer + SYN-ACK
        assert_eq!(srv.state, State::SynRcvd);
        assert_eq!(srv.dst, cli_ip);
        assert_eq!(srv.dport, 5000);
        assert!(r > 0);
        let n = cli.on_ip(1, &b[..r], &mut a); // client -> Established, sends ACK
        assert_eq!(cli.state, State::Established);
        assert!(n > 0);
        let _ = srv.on_ip(1, &a[..n], &mut b); // server -> Established on the final ACK
        assert_eq!(srv.state, State::Established);

        // Client -> server data; server buffers + ACKs; client's send window drains on ACK.
        cli.enqueue(b"GET / HTTP/1.1");
        let n = cli.pump_tx(1000, &mut a);
        let r = srv.on_ip(1, &a[..n], &mut b);
        assert_eq!(srv.rx_data(), b"GET / HTTP/1.1");
        assert!(r > 0);
        let _ = cli.on_ip(1, &b[..r], &mut a);
        assert_eq!(cli.snd_len, 0);

        // Server -> client data (a TLS record flight would be several of these).
        srv.take_rx();
        srv.enqueue(b"HTTP/1.1 101\r\n\r\n");
        let n = srv.pump_tx(1000, &mut b);
        let _ = cli.on_ip(1, &b[..n], &mut a);
        assert_eq!(cli.rx_data(), b"HTTP/1.1 101\r\n\r\n");
    }

    /// Fill in the IPv4 total length, header checksum and TCP checksum of a hand-built
    /// datagram (`ip` is exactly the datagram), as a real peer's stack would.
    fn fill_checksums(ip: &mut [u8]) {
        let len = ip.len();
        ip[2..4].copy_from_slice(&(len as u16).to_be_bytes());
        let ihl = ((ip[0] & 0x0f) as usize) * 4;
        ip[10..12].copy_from_slice(&[0, 0]);
        let c = csum(&ip[..ihl], 0);
        ip[10..12].copy_from_slice(&c.to_be_bytes());
        ip[ihl + 16..ihl + 18].copy_from_slice(&[0, 0]);
        let mut sum = 0u32;
        for w in ip[12..20].chunks(2) {
            sum += ((w[0] as u32) << 8) | w[1] as u32;
        }
        sum += 6 + (len - ihl) as u32;
        let c = csum(&ip[ihl..], sum);
        ip[ihl + 16..ihl + 18].copy_from_slice(&c.to_be_bytes());
        assert!(rx_checksums_ok(ip, ihl));
    }

    #[test]
    fn corrupted_segment_is_dropped_not_delivered() {
        // A data segment with one payload byte flipped in flight (its TCP checksum no
        // longer matches) must never reach the stream: it is dropped, counted, and the
        // retransmitted good copy is delivered. Before the RX checksum check the flipped
        // byte went straight to TLS and ended the session with bad_record_mac.
        let (cli_ip, srv_ip) = ([10, 0, 0, 1], [10, 0, 0, 2]);
        let mut cli = TcpConn::new(cli_ip, srv_ip, 5000, 443, 1000);
        let mut srv = TcpConn::listen(srv_ip, 443, 9000);
        let (mut a, mut b) = ([0u8; 1600], [0u8; 1600]);
        let n = cli.connect(&mut a);
        let r = srv.on_ip(1, &a[..n], &mut b);
        let n = cli.on_ip(1, &b[..r], &mut a);
        let _ = srv.on_ip(1, &a[..n], &mut b);
        assert_eq!(srv.state, State::Established);

        cli.enqueue(b"record");
        let n = cli.pump_tx(1000, &mut a);
        let good = a;
        a[n - 1] ^= 0x01; // flip the last payload byte
        assert_eq!(srv.on_ip(1, &a[..n], &mut b), 0, "no ACK for a corrupt segment");
        assert_eq!(srv.rx_data(), b"", "corrupt bytes never reach the stream");
        assert_eq!(srv.stats.rx_bad_csum, 1);

        // A corrupt IP header is dropped too.
        let mut hdr = good;
        hdr[8] ^= 0x01; // TTL
        assert_eq!(srv.on_ip(1, &hdr[..n], &mut b), 0);
        assert_eq!(srv.stats.rx_bad_csum, 2);

        // The intact copy (the peer's retransmit) is accepted.
        assert!(srv.on_ip(1, &good[..n], &mut b) > 0);
        assert_eq!(srv.rx_data(), b"record");
        assert_eq!(srv.stats.rx_bad_csum, 2);
    }

    #[test]
    fn send_window_pipelines_multiple_segments() {
        // Establish a connection, then prove the send window puts SEVERAL segments in
        // flight before any ACK (the whole point vs stop-and-wait), bounded by the peer's
        // advertised window, and that a cumulative ACK frees the buffer.
        let (cli_ip, srv_ip) = ([10, 0, 0, 1], [10, 0, 0, 2]);
        let mut cli = TcpConn::new(cli_ip, srv_ip, 5000, 443, 1000);
        let mut srv = TcpConn::listen(srv_ip, 443, 9000);
        let (mut a, mut b) = ([0u8; 1600], [0u8; 1600]);
        let n = cli.connect(&mut a);
        let r = srv.on_ip(1, &a[..n], &mut b);
        let n = cli.on_ip(1, &b[..r], &mut a);
        let _ = srv.on_ip(1, &a[..n], &mut b); // both Established; peer_wnd learned from the handshake
        assert!(srv.peer_wnd >= 1500);
        // Pin a modest peer window so the cap below is exercised regardless of our own rx size
        // (the handshake learned peer_wnd from the client's advertised window = RX_BUF); a real
        // ACK re-learns the client's actual window and reopens it for the rest of the transfer.
        srv.peer_wnd = 1600;

        // Pipelining: enqueue 2000 bytes (fits the send buffer), then pump TWICE with no ACK
        // in between — a second segment must go out before the first is acknowledged
        // (stop-and-wait would emit exactly one).
        const N: usize = 2000;
        let payload = [0x5au8; N];
        assert_eq!(srv.enqueue(&payload), N);
        let s1 = srv.pump_tx(1000, &mut b);
        let mut a2 = [0u8; 1600];
        let s2 = srv.pump_tx(1000, &mut a2);
        assert!(s1 > 0 && s2 > 0, "two segments in flight before any ACK: {s1},{s2}");
        assert_eq!(srv.sent, 1600, "in-flight capped at the peer's 1600-byte window");

        // Deliver everything: the client buffers + ACKs each segment and drains so its window
        // reopens; the server streams the rest. All 2000 bytes arrive, in order.
        let mut delivered = 0usize;
        // The first two segments (s1 in `b`, s2 in `a2`) went out before any ACK.
        let r = cli.on_ip(1, &b[..s1], &mut a);
        delivered += cli.rx_len;
        cli.take_rx();
        if r > 0 {
            let _ = srv.on_ip(1, &a[..r], &mut b);
        }
        let r = cli.on_ip(1, &a2[..s2], &mut a);
        delivered += cli.rx_len;
        cli.take_rx();
        if r > 0 {
            let _ = srv.on_ip(1, &a[..r], &mut b);
        }
        for _ in 0..60 {
            if srv.snd_len == 0 {
                break;
            }
            let m = srv.pump_tx(1000, &mut b);
            if m > 0 {
                let r = cli.on_ip(1, &b[..m], &mut a);
                delivered += cli.rx_len;
                cli.take_rx();
                if r > 0 {
                    let _ = srv.on_ip(1, &a[..r], &mut b);
                }
            } else {
                let mut w = [0u8; 80];
                let wn = cli.window_ack(&mut w);
                if wn > 0 {
                    let _ = srv.on_ip(1, &w[..wn], &mut b);
                }
            }
        }
        assert_eq!(delivered, N, "all bytes delivered in order");
        assert_eq!(srv.snd_len, 0, "send buffer fully acknowledged");
    }

    #[test]
    fn dead_peer_tears_down_after_max_rto() {
        // A peer that vanishes mid-request (times out, no clean RST) leaves data in flight.
        // After MAX_RTO_RETRIES unacked RTOs the server declares it dead and goes to Done so
        // it can re-listen — without this a single-connection TLS server is locked out to
        // every reconnect forever (observed wedging the netstack player under fx_bench).
        let (cli_ip, srv_ip) = ([10, 0, 0, 1], [10, 0, 0, 2]);
        let mut cli = TcpConn::new(cli_ip, srv_ip, 5000, 443, 1000);
        let mut srv = TcpConn::listen(srv_ip, 443, 9000);
        let (mut a, mut b) = ([0u8; 1600], [0u8; 1600]);
        let n = cli.connect(&mut a);
        let r = srv.on_ip(1, &a[..n], &mut b);
        let n = cli.on_ip(1, &b[..r], &mut a);
        let _ = srv.on_ip(1, &a[..n], &mut b);
        assert_eq!(srv.state, State::Established);

        // Server replies, the client never ACKs (gone). Drive the RTO past the limit.
        srv.enqueue(b"perf_report reply");
        let _ = srv.pump_tx(1, &mut b);
        let mut t = 1u32;
        for _ in 0..(MAX_RTO_RETRIES + 3) {
            t = t.wrapping_add(RTO_MAX_MS + 1);
            let _ = srv.tick(t, &mut b);
        }
        assert_eq!(srv.state, State::Done, "dead peer -> connection torn down");
        assert_eq!(srv.done_why, DoneWhy::RtoGiveUp as u8, "the device log names it: peer gone");

        // A LIVE peer that keeps ACKing never trips it: the counter resets on each ACK.
        let mut srv2 = TcpConn::listen(srv_ip, 443, 7000);
        let mut cli2 = TcpConn::new(cli_ip, srv_ip, 5001, 443, 2000);
        let n = cli2.connect(&mut a);
        let r = srv2.on_ip(1, &a[..n], &mut b);
        let n = cli2.on_ip(1, &b[..r], &mut a);
        let _ = srv2.on_ip(1, &a[..n], &mut b);
        let mut t2 = 1u32;
        for _ in 0..(MAX_RTO_RETRIES + 3) {
            srv2.enqueue(b"x");
            let m = srv2.pump_tx(t2, &mut b);
            let r = cli2.on_ip(1, &b[..m], &mut a); // client ACKs each
            if r > 0 {
                let _ = srv2.on_ip(1, &a[..r], &mut b);
            }
            t2 = t2.wrapping_add(RTO_MAX_MS + 1);
        }
        assert_eq!(srv2.state, State::Established, "a live, ACKing peer is never dropped");
    }

    // A peer that still thinks it's connected — e.g. after the server reclaimed its wedged
    // slot to a fresh LISTEN — keeps sending ACK/data. The listener must RST it (RFC 793) so
    // it reconnects immediately instead of hanging until its own timeout, and a legitimate new
    // SYN (the reconnect) still latches normally. (Regression guard for the dominant "timed
    // out during opening handshake" HITL flake.)
    #[test]
    fn listener_ignores_delayed_reset_then_accepts_syn() {
        let mut cli = TcpConn::new([10, 0, 0, 1], [10, 0, 0, 2], 5000, 443, 1000);
        let mut srv = TcpConn::listen([10, 0, 0, 2], 443, 9000);
        let mut a = [0u8; 1600];
        let mut b = [0u8; 1600];
        let n = cli.build(RST | ACK, 1000, &[], &mut a);
        assert_eq!(srv.on_ip(1, &a[..n], &mut b), 0);
        assert_eq!(srv.state, State::Listen);
        let n = cli.connect(&mut a);
        assert!(srv.on_ip(2, &a[..n], &mut b) > 0);
        assert_eq!(srv.state, State::SynRcvd);
    }

    // The device log's close reason when no layer above names one: the peer's FIN.
    #[test]
    fn a_peer_fin_is_named_done_why() {
        let cli_ip = [10, 0, 0, 2];
        let srv_ip = [10, 0, 0, 1];
        let mut cli = TcpConn::new(cli_ip, srv_ip, 50000, 443, 1000);
        let mut srv = TcpConn::listen(srv_ip, 443, 9000);
        let mut a = [0u8; 1600];
        let mut b = [0u8; 1600];
        let n = cli.connect(&mut a);
        let r = srv.on_ip(1, &a[..n], &mut b);
        let n = cli.on_ip(1, &b[..r], &mut a);
        let _ = srv.on_ip(1, &a[..n], &mut b);
        assert_eq!(srv.state, State::Established);
        assert_eq!(srv.done_why, DoneWhy::None as u8);
        let n = cli.close(&mut a);
        assert!(n > 0);
        let _ = srv.on_ip(2, &a[..n], &mut b);
        assert_eq!(srv.state, State::Done);
        assert_eq!(srv.done_why, DoneWhy::PeerFin as u8);
    }

    // A browser preconnect: the peer completes the handshake and then sits idle. When the
    // server reclaims the slot it must ABORT the connection (RST to the peer) so the peer's
    // pooled socket is dead before it is reused, instead of discovering it by sending a
    // request into the void (Chrome's ERR_TOO_MANY_RETRIES).
    #[test]
    fn reclaiming_an_idle_peer_resets_it_first() {
        let cli_ip = [10, 0, 0, 1];
        let srv_ip = [10, 0, 0, 2];
        let mut cli = TcpConn::new(cli_ip, srv_ip, 5000, 443, 1000);
        let mut srv = TcpConn::listen(srv_ip, 443, 9000);
        let mut a = [0u8; 1600];
        let mut b = [0u8; 1600];
        let n = cli.connect(&mut a);
        let r = srv.on_ip(1, &a[..n], &mut b);
        let n = cli.on_ip(1, &b[..r], &mut a);
        let _ = srv.on_ip(1, &a[..n], &mut b);
        assert_eq!((srv.state, cli.state), (State::Established, State::Established));

        let r = srv.abort(&mut b);
        assert!(r > 0, "an established peer gets a reset");
        let ihl = ((b[0] & 0x0f) as usize) * 4;
        assert_eq!(&b[16..20], &cli_ip, "addressed to the idle peer");
        assert!(b[ihl + 13] & RST != 0, "carries RST");
        assert_eq!(srv.state, State::Done);
        assert_eq!(srv.done_why, DoneWhy::Aborted as u8);
        // The client accepts it (in-window RST) and tears down without having sent a byte.
        let _ = cli.on_ip(2, &b[..r], &mut a);
        assert_eq!(cli.state, State::Done, "the idle client learns its socket is dead");
        assert_eq!(cli.done_why, DoneWhy::PeerRst as u8, "the peer's RST, as the device log names it");

        // Nothing to abort on a listener or an already-dead slot.
        let mut lst = TcpConn::listen(srv_ip, 443, 1);
        assert_eq!(lst.abort(&mut b), 0);
        assert_eq!(srv.abort(&mut b), 0);
    }

    #[test]
    fn listener_rsts_a_stale_peer() {
        let cli_ip = [10, 0, 0, 1];
        let srv_ip = [10, 0, 0, 2];
        let mut cli = TcpConn::new(cli_ip, srv_ip, 5000, 443, 1000);
        let mut srv = TcpConn::listen(srv_ip, 443, 9000);
        let mut a = [0u8; 1600];
        let mut b = [0u8; 1600];
        // Establish.
        let n = cli.connect(&mut a);
        let r = srv.on_ip(1, &a[..n], &mut b);
        let n = cli.on_ip(1, &b[..r], &mut a);
        let _ = srv.on_ip(1, &a[..n], &mut b);
        assert_eq!(srv.state, State::Established);

        // The server RECLAIMS the slot to a fresh listener (what ns_tcp_listen does). Note the
        // reclaim clears serving_live — a fresh LISTEN never sheds.
        srv = TcpConn::listen(srv_ip, 443, 0x5000);
        assert_eq!(srv.state, State::Listen);

        // The unaware client retransmits data (ACK set). A SYN would latch; this ACK must be
        // RST — not silently dropped.
        cli.enqueue(b"TLS ClientHello...");
        let n = cli.pump_tx(1000, &mut a);
        let r = srv.on_ip(1, &a[..n], &mut b);
        assert!(r > 0, "listener must answer a stale ACK with a RST, not drop it");
        assert_eq!(srv.state, State::Listen, "an ACK must NOT advance a listener");
        let ihl = ((b[0] & 0x0f) as usize) * 4;
        assert_eq!(&b[16..20], &cli_ip, "RST is addressed to the stale peer");
        assert!(b[ihl + 13] & RST != 0, "reply carries the RST flag");

        // The client tears down on the RST (so its ws layer reconnects with a fresh SYN).
        let _ = cli.on_ip(1, &b[..r], &mut a);
        assert_eq!(cli.state, State::Done, "client resets on the RST");

        // A brand-new SYN (the reconnect) is still accepted cleanly.
        let mut cli2 = TcpConn::new(cli_ip, srv_ip, 5001, 443, 7000);
        let n = cli2.connect(&mut a);
        let r = srv.on_ip(1, &a[..n], &mut b);
        assert!(r > 0);
        assert_eq!(srv.state, State::SynRcvd, "a fresh SYN latches normally");
    }

    /// A SYN latched, its SYN-ACK lost on the air: the server half of that handshake.
    fn synack_lost() -> (TcpConn, TcpConn) {
        let (cli_ip, srv_ip) = ([10, 0, 0, 1], [10, 0, 0, 2]);
        let mut cli = TcpConn::new(cli_ip, srv_ip, 5000, 443, 1000);
        let mut srv = TcpConn::listen(srv_ip, 443, 0x3000);
        let (mut a, mut b) = ([0u8; 1600], [0u8; 1600]);
        let n = cli.connect(&mut a);
        assert!(srv.on_ip(1, &a[..n], &mut b) > 0);
        assert_eq!(srv.state, State::SynRcvd);
        (cli, srv)
    }

    /// The ms at which `srv` sends its next segment by itself, and its length.
    fn next_tick(srv: &mut TcpConn, from: u32, until: u32, b: &mut [u8]) -> Option<(u32, usize)> {
        (from..until).find_map(|t| {
            let n = srv.tick(t, b);
            (n > 0).then_some((t, n))
        })
    }

    #[test]
    fn a_lost_synack_is_sent_again_and_the_waiting_client_connects() {
        let (mut cli, mut srv) = synack_lost();
        let (mut a, mut b) = ([0u8; 1600], [0u8; 1600]);
        let (t, n) = next_tick(&mut srv, 1, 4000, &mut b).expect("the SYN-ACK is resent");
        assert_eq!(t, 1 + RTO_INITIAL_MS);
        let r = cli.on_ip(t, &b[..n], &mut a);
        assert_eq!(cli.state, State::Established);
        let _ = srv.on_ip(t, &a[..r], &mut b);
        assert_eq!(srv.state, State::Established);
        // The handshake's timer does not leak into the data phase.
        assert_eq!(next_tick(&mut srv, t, t + 10_000, &mut b), None);
        assert_eq!((srv.rto_count, srv.rto_ms), (0, RTO_INITIAL_MS));
    }

    #[test]
    fn a_client_that_gave_up_frees_the_slot_on_the_resent_synack() {
        let (_gone, mut srv) = synack_lost();
        let (mut a, mut b) = ([0u8; 1600], [0u8; 1600]);
        let (t, n) = next_tick(&mut srv, 1, 4000, &mut b).expect("the SYN-ACK is resent");
        // The client's socket is closed: its host answers our SYN-ACK with a RST.
        let mut host = TcpConn::listen([10, 0, 0, 1], 5000, 1);
        let r = host.on_ip(t, &b[..n], &mut a);
        assert!(r > 0 && a[IP_HDR + 13] & RST != 0);
        let _ = srv.on_ip(t, &a[..r], &mut b);
        assert_eq!(srv.state, State::Done, "the app re-listens on Done");
    }

    #[test]
    fn a_silent_client_gets_three_more_synacks_and_no_others() {
        let (_gone, mut srv) = synack_lost();
        let mut b = [0u8; 1600];
        let (mut at, mut t) = (std::vec::Vec::new(), 1);
        while let Some((s, n)) = next_tick(&mut srv, t, 60_000, &mut b) {
            assert_eq!(b[IP_HDR + 13] & (SYN | ACK), SYN | ACK);
            assert!(n > 0);
            at.push(s);
            t = s;
        }
        assert_eq!(at, [301, 901, 2101]);
        assert_eq!(srv.state, State::SynRcvd); // the app's gate decides what happens next
    }

    // While the single slot is a LIVE, actively-serving session (serving_live armed by the
    // app once the WS is up), a SYN from a DIFFERENT peer is fast-REJECTED (RST|ACK) so it
    // retries in ~1-2s rather than hanging to its own timeout. The busy connection is
    // untouched, and its own traffic keeps flowing. (Graceful load-shedding for
    // many-simultaneous-clients; validated against the 24-way tls_churn.)
    #[test]
    fn busy_slot_rejects_a_new_syn_when_serving_live() {
        let a_ip = [10, 0, 0, 1];
        let b_ip = [10, 0, 0, 3];
        let srv_ip = [10, 0, 0, 2];
        let mut a = [0u8; 1600];
        let mut b = [0u8; 1600];
        let mut srv = TcpConn::listen(srv_ip, 443, 9000);
        // Peer A establishes and holds the slot.
        let mut cli_a = TcpConn::new(a_ip, srv_ip, 5000, 443, 1000);
        let n = cli_a.connect(&mut a);
        let r = srv.on_ip(1, &a[..n], &mut b);
        let n = cli_a.on_ip(1, &b[..r], &mut a);
        let _ = srv.on_ip(1, &a[..n], &mut b);
        assert_eq!(srv.state, State::Established);
        assert_eq!(srv.dst, a_ip);
        // The app arms load-shedding once the WS session is up and serving.
        srv.set_serving_live(true);

        // Peer B sends a SYN while the slot is a live session → RST|ACK reject, slot unchanged.
        let mut cli_b = TcpConn::new(b_ip, srv_ip, 6000, 443, 2000);
        let n = cli_b.connect(&mut a);
        let r = srv.on_ip(1, &a[..n], &mut b);
        assert!(r > 0, "a new SYN at a live busy slot must be rejected, not dropped");
        assert_eq!(srv.state, State::Established, "the busy slot is untouched");
        assert_eq!(srv.dst, a_ip, "the busy slot still belongs to peer A");
        let ihl = ((b[0] & 0x0f) as usize) * 4;
        assert_eq!(&b[16..20], &b_ip, "reject is addressed to peer B");
        assert!(b[ihl + 13] & RST != 0, "reject carries RST");
        // Peer B tears down on the reject and can retry immediately.
        let _ = cli_b.on_ip(1, &b[..r], &mut a);
        assert_eq!(cli_b.state, State::Done);

        // Peer A's own traffic still flows (the reject didn't disturb the live slot).
        cli_a.enqueue(b"hello");
        let n = cli_a.pump_tx(1000, &mut a);
        let r = srv.on_ip(1, &a[..n], &mut b);
        assert_eq!(srv.rx_data(), b"hello");
        assert!(r > 0);
    }

    // Session takeover (#444): with the app's idle verdict armed, a newcomer's SYN at a live
    // slot is not refused but latched as a takeover request (and dropped, so it retransmits
    // onto the fresh listener the app opens); the live slot is untouched until the app acts.
    // Without the verdict (a busy session) the same SYN is still RST-refused.
    #[test]
    fn idle_live_slot_latches_a_takeover_instead_of_refusing() {
        let a_ip = [10, 0, 0, 1];
        let b_ip = [10, 0, 0, 3];
        let srv_ip = [10, 0, 0, 2];
        let mut a = [0u8; 1600];
        let mut b = [0u8; 1600];
        let mut srv = TcpConn::listen(srv_ip, 443, 9000);
        let mut cli_a = TcpConn::new(a_ip, srv_ip, 5000, 443, 1000);
        let n = cli_a.connect(&mut a);
        let r = srv.on_ip(1, &a[..n], &mut b);
        let n = cli_a.on_ip(1, &b[..r], &mut a);
        let _ = srv.on_ip(1, &a[..n], &mut b);
        assert_eq!(srv.state, State::Established);
        srv.set_serving_live(true);
        assert!(!srv.take_takeover_request(), "nothing asked yet");

        // Busy (no idle verdict): refused, no request latched.
        let mut cli_b = TcpConn::new(b_ip, srv_ip, 6000, 443, 2000);
        let n = cli_b.connect(&mut a);
        assert!(srv.on_ip(1, &a[..n], &mut b) > 0, "a busy session still refuses");
        assert!(!srv.take_takeover_request());

        // Idle: the newcomer's SYN is dropped (it retransmits) and latched.
        srv.set_takeover_ok(true);
        let mut cli_c = TcpConn::new(b_ip, srv_ip, 6001, 443, 3000);
        let n = cli_c.connect(&mut a);
        assert_eq!(srv.on_ip(1, &a[..n], &mut b), 0, "no RST for a takeover");
        assert_eq!(cli_c.state, State::SynSent, "the newcomer keeps waiting for its retransmit");
        assert_eq!(srv.state, State::Established, "the old session is the app's to close");
        assert_eq!(srv.dst, a_ip);
        assert!(srv.take_takeover_request(), "the takeover request is latched");
        assert!(!srv.take_takeover_request(), "…and cleared once read");

        // The app closes the idle session and re-listens: the retransmitted SYN latches, and
        // the fresh listener has neither the verdict nor a stale request.
        srv = TcpConn::listen(srv_ip, 443, 0x7000);
        assert!(!srv.takeover_ok && !srv.take_takeover_request());
        let n = cli_c.connect(&mut a);
        assert!(srv.on_ip(1, &a[..n], &mut b) > 0);
        assert_eq!(srv.state, State::SynRcvd, "the newcomer gets the slot");
    }

    // THE regression guard for #199/#204: the SAME client's post-WS cert-trust-page GET
    // reconnect (a fresh SYN on a NEW source port, arriving during the close->re-LISTEN
    // transition) must NEVER be RST-refused. #199 RST'd a busy-slot SYN unconditionally and
    // reset exactly this reconnect, hard-failing e2e_netstack ("a plain GET / must serve the
    // trust page"). The guard: the app DISARMS serving_live the instant it begins closing
    // (before close_notify) — so a busy-slot SYN during the closing window is silently
    // dropped (its old, safe behavior), never reset; and once the slot re-LISTENs the SYN
    // latches cleanly. This test drives both sub-cases.
    #[test]
    fn cert_get_reconnect_after_ws_is_not_reset() {
        let cli_ip = [10, 0, 0, 1];
        let srv_ip = [10, 0, 0, 2];
        let mut a = [0u8; 1600];
        let mut b = [0u8; 1600];
        // Peer establishes a live WS session (serving_live armed).
        let mut srv = TcpConn::listen(srv_ip, 443, 9000);
        let mut ws = TcpConn::new(cli_ip, srv_ip, 5000, 443, 1000);
        let n = ws.connect(&mut a);
        let r = srv.on_ip(1, &a[..n], &mut b);
        let n = ws.on_ip(1, &b[..r], &mut a);
        let _ = srv.on_ip(1, &a[..n], &mut b);
        assert_eq!(srv.state, State::Established);
        srv.set_serving_live(true);

        // The WS session ends: the app begins closing and DISARMS serving_live BEFORE
        // close_notify. The slot is still Established (FIN not yet exchanged) — this is the
        // exact transition window where the cert-GET reconnect arrives.
        srv.set_serving_live(false);

        // Sub-case 1: the same client reconnects on a NEW source port (a fresh SYN) while the
        // old slot is still Established+closing. It must NOT be RST-refused (that was the
        // regression). With serving_live disarmed it is silently dropped (r==0) — the client's
        // SYN simply retransmits and latches once the slot re-LISTENs, exactly as before.
        let mut cert = TcpConn::new(cli_ip, srv_ip, 5001, 443, 4000);
        let n = cert.connect(&mut a);
        let r = srv.on_ip(1, &a[..n], &mut b);
        assert_eq!(r, 0, "a cert-GET reconnect during the closing window must NOT be reset");
        assert_eq!(cert.state, State::SynSent, "the reconnecting client is untouched (no RST)");
        assert_eq!(srv.state, State::Established, "the closing slot is undisturbed");

        // Sub-case 2: the slot completes its close and re-LISTENs (ns_tcp_listen). The cert-GET
        // SYN (retransmitted by the client) now latches cleanly and gets served.
        srv = TcpConn::listen(srv_ip, 443, 0x4000);
        let n = cert.connect(&mut a); // client retransmits its SYN
        let r = srv.on_ip(1, &a[..n], &mut b);
        assert!(r > 0, "the re-LISTENed slot answers the cert-GET SYN with a SYN-ACK");
        assert_eq!(srv.state, State::SynRcvd, "cert-GET reconnect latches on the fresh listener");
        let ihl = ((b[0] & 0x0f) as usize) * 4;
        assert!(b[ihl + 13] & SYN != 0 && b[ihl + 13] & ACK != 0, "it's a SYN-ACK, not a RST");
        assert!(b[ihl + 13] & RST == 0, "the cert-GET reconnect is never RST");
    }
    // Establish a client<->server pair (both Established) and return them, with the peer
    // window pinned large so pump_tx can put several segments in flight.
    fn ack_no(seg: &[u8]) -> u32 {
        u32::from_be_bytes([seg[IP_HDR + 8], seg[IP_HDR + 9], seg[IP_HDR + 10], seg[IP_HDR + 11]])
    }

    #[test]
    fn delayed_ack_defers_one_segment_and_acks_every_second() {
        let (mut cli, mut srv) = established_pair();
        srv.delay_ack = true;
        let (mut a, mut b) = ([0u8; 1600], [0u8; 1600]);
        assert_eq!(cli.enqueue(&[1u8; 1000]), 1000);
        let n = cli.pump_tx(10, &mut a);
        assert_eq!(srv.on_ip(10, &a[..n], &mut b), 0, "the 1st segment's ACK waits");
        assert_eq!(srv.stats.ack_deferred, 1);
        assert_eq!(cli.enqueue(&[2u8; 500]), 500);
        let n = cli.pump_tx(11, &mut a);
        assert!(n > 0);
        let r = srv.on_ip(11, &a[..n], &mut b);
        assert!(r > 0, "every 2nd new segment is ACKed at once");
        assert_eq!(ack_no(&b[..r]), srv.rcv_nxt());
        assert_eq!(srv.ack_flush(&mut b), 0, "nothing left to flush");
    }

    #[test]
    fn delayed_ack_rides_the_reply_or_the_flush() {
        let (mut cli, mut srv) = established_pair();
        srv.delay_ack = true;
        let (mut a, mut b) = ([0u8; 1600], [0u8; 1600]);
        cli.enqueue(&[1u8; 300]);
        let n = cli.pump_tx(10, &mut a);
        assert_eq!(srv.on_ip(10, &a[..n], &mut b), 0);
        // The app answers: the reply segment carries the ACK, so no bare ACK follows.
        srv.enqueue(&[9u8; 40]);
        let r = srv.pump_tx(11, &mut b);
        assert!(r > 0);
        assert_eq!(ack_no(&b[..r]), srv.rcv_nxt());
        assert_eq!(srv.ack_flush(&mut b), 0);
        // No reply this time: the end-of-pass flush sends the ACK.
        cli.on_ip(12, &b[..r], &mut a);
        cli.enqueue(&[2u8; 300]);
        let n = cli.pump_tx(13, &mut a);
        assert_eq!(srv.on_ip(13, &a[..n], &mut b), 0);
        let f = srv.ack_flush(&mut b);
        assert!(f > 0);
        assert_eq!(ack_no(&b[..f]), srv.rcv_nxt());
        assert_eq!(srv.stats.ack_flushed, 1);
    }

    #[test]
    fn delayed_ack_folds_a_duplicate_burst_into_one_ack() {
        let (mut cli, mut srv) = established_pair();
        srv.delay_ack = true;
        let (mut a, mut b) = ([0u8; 1600], [0u8; 1600]);
        cli.enqueue(&[1u8; 300]);
        let n = cli.pump_tx(10, &mut a);
        let seg = a;
        let r = srv.on_ip(10, &seg[..n], &mut b);
        assert_eq!(r, 0);
        assert!(srv.ack_flush(&mut b) > 0);
        // The peer missed that ACK and resends the segment five times in one pass.
        for _ in 0..5 {
            assert_eq!(srv.on_ip(20, &seg[..n], &mut b), 0, "a duplicate's re-ACK waits");
        }
        assert_eq!(srv.stats.rx_dup, 5);
        let f = srv.ack_flush(&mut b);
        assert!(f > 0, "the pass still re-ACKs the duplicates, once");
        assert_eq!(ack_no(&b[..f]), srv.rcv_nxt());
        assert_eq!(srv.ack_flush(&mut b), 0);
    }

    #[test]
    fn delayed_ack_still_acks_out_of_order_data_at_once() {
        let (mut cli, mut srv) = established_pair();
        srv.delay_ack = true;
        let (mut a, mut b) = ([0u8; 1600], [0u8; 1600]);
        cli.enqueue(&[1u8; 300]);
        let _lost = cli.pump_tx(10, &mut a);
        cli.enqueue(&[2u8; 300]);
        let n = cli.pump_tx(10, &mut a);
        let r = srv.on_ip(10, &a[..n], &mut b);
        assert!(r > 0, "out-of-order data is ACKed at once (dup-ACK / SACK for the peer)");
    }

    #[test]
    fn delay_ack_off_acks_every_segment() {
        let (mut cli, mut srv) = established_pair();
        let (mut a, mut b) = ([0u8; 1600], [0u8; 1600]);
        cli.enqueue(&[1u8; 300]);
        let n = cli.pump_tx(10, &mut a);
        assert!(srv.on_ip(10, &a[..n], &mut b) > 0);
        assert_eq!(srv.ack_flush(&mut b), 0);
    }

    fn established_pair() -> (TcpConn, TcpConn) {
        let (cli_ip, srv_ip) = ([10, 0, 0, 1], [10, 0, 0, 2]);
        let mut cli = TcpConn::new(cli_ip, srv_ip, 5000, 443, 1000);
        let mut srv = TcpConn::listen(srv_ip, 443, 9000);
        let (mut a, mut b) = ([0u8; 1600], [0u8; 1600]);
        let n = cli.connect(&mut a);
        let r = srv.on_ip(1, &a[..n], &mut b);
        let n = cli.on_ip(1, &b[..r], &mut a);
        let _ = srv.on_ip(1, &a[..n], &mut b);
        assert_eq!(srv.state, State::Established);
        assert_eq!(cli.state, State::Established);
        srv.peer_wnd = 16384;
        (cli, srv)
    }

    /// Regression for the DEVICE SILENT trace-dump stall (#358 + #360 on the C6): the TX
    /// path lost the FIRST of two back-to-back frames (the queue was re-armed with the next
    /// frame while the first was still on air). A 1577-byte reply is 1400 + 177 back to back, so segment 1 was
    /// lost; the tail-loss probe (once per flight) was lost too under background load, and
    /// the go-back-N RTO then re-sent both segments back to back — losing segment 1 again,
    /// every time, until the peer gave up after 5 s. Model that channel (rig serial trace:
    /// srtt 17 ms, one TLP, then RTOs at 120..2000 ms each followed by a dup-ACK for
    /// segment 2 only) and require the reply to get through: a retransmission must not
    /// repeat the burst that lost it.
    #[test]
    fn rto_recovers_when_first_of_back_to_back_segments_is_always_lost() {
        let (mut cli, mut srv) = established_pair();
        // A measured LAN RTT (as on the rig), so the tail-loss probe is armed.
        srv.rtt_update(17);
        let reply: Vec<u8> = (0..1577u32).map(|i| (i * 7 + 3) as u8).collect();
        assert_eq!(srv.enqueue(&reply), reply.len());
        let mut got: Vec<u8> = Vec::new();
        let mut to_srv: Vec<Vec<u8>> = Vec::new();
        let mut buf = [0u8; 1600];
        let mut dropped = 0;
        let mut done_at = None;
        for now in 2..6000u32 {
            // One loopTask pass: the peer's ACKs, the RTO/TLP tick, then stream the window.
            let mut burst: Vec<Vec<u8>> = Vec::new();
            for seg in to_srv.drain(..) {
                let n = srv.on_ip(now, &seg, &mut buf);
                if n > 0 {
                    burst.push(buf[..n].to_vec());
                }
            }
            let tlp_before = srv.stats.tlp;
            let n = srv.tick(now, &mut buf);
            if n > 0 && !(tlp_before == 0 && srv.stats.tlp == 1) {
                burst.push(buf[..n].to_vec()); // (the first probe is lost to background load)
            } else if n > 0 {
                dropped += 1;
            }
            loop {
                let n = srv.pump_tx(now, &mut buf);
                if n == 0 {
                    break;
                }
                burst.push(buf[..n].to_vec());
            }
            // The re-armed TX queue: of frames sent back to back, only the last survives.
            dropped += burst.len().saturating_sub(1);
            if let Some(seg) = burst.pop() {
                let mut ack = [0u8; 1600];
                let r = cli.on_ip(now, &seg, &mut ack);
                got.extend_from_slice(cli.rx_data());
                cli.take_rx();
                if r > 0 {
                    to_srv.push(ack[..r].to_vec());
                }
            }
            if got.len() == reply.len() && srv.snd_len == 0 {
                done_at = Some(now);
                break;
            }
        }
        assert!(dropped > 1, "the channel never dropped anything: test is vacuous");
        assert_eq!(srv.state, State::Established, "connection torn down by RTO give-up");
        assert!(
            got == reply,
            "reply never got through the lossy back-to-back channel ({} of {} bytes)",
            got.len(),
            reply.len()
        );
        // The peer (ctrl_budget_probe) gives up on a trace page after 5 s; one RTO is enough.
        assert!(done_at.unwrap() < 1000, "recovered only after {done_at:?} ms");
    }

    /// After the loss is repaired (the ACK advances), the window opens up again: the
    /// one-segment loss window must not stick.
    #[test]
    fn recovery_window_reopens_after_ack() {
        let (mut cli, mut srv) = established_pair();
        let mut b = [0u8; 1600];
        let mut a = [0u8; 1600];
        srv.enqueue(&[1u8; 2000]);
        while srv.pump_tx(10, &mut b) > 0 {}
        assert_eq!(srv.sent, 2000);
        // Nothing acked: RTO fires, rewinds, and resends only the oldest segment.
        let n = srv.tick(10 + srv.rto_ms + 1, &mut b);
        assert!(n > 0);
        assert!(srv.in_recovery);
        assert_eq!(srv.sent, SND_MSS);
        assert_eq!(srv.pump_tx(400, &mut b), 0, "loss window holds a single segment");
        // The client gets it and ACKs; the rest streams out again.
        let r = cli.on_ip(400, &b[..n], &mut a);
        let _ = srv.on_ip(401, &a[..r], &mut b);
        assert!(!srv.in_recovery);
        assert!(srv.pump_tx(402, &mut b) > 0);
        assert_eq!(srv.sent, 2000 - SND_MSS);
    }

    #[test]
    fn fast_retransmit_on_three_dup_acks() {
        // Prove a lost middle segment is fast-retransmitted on the 3rd duplicate ACK,
        // WITHOUT waiting out the RTO — the whole point of RFC 5681 fast retransmit.
        let (mut cli, mut srv) = established_pair();
        let mut b = [0u8; 1600];
        let mut a = [0u8; 1600];

        // Server sends 4 distinct segments; the CLIENT never receives seg #1 (dropped), but
        // does receive #2..#4 — each of which makes the client re-ACK its (unchanged)
        // rcv_nxt. Those are duplicate ACKs from the server's point of view. Enqueue+pump
        // per segment so each pump emits ONE bounded segment (all four fit in SND_BUF).
        const SEG: usize = 500;
        // seg1 (dropped): enqueue+pump but DON'T deliver to the client.
        assert_eq!(srv.enqueue(&[0x11u8; SEG]), SEG);
        let _lost = srv.pump_tx(100, &mut b);
        let una_before = srv.snd_una;
        // seg2..seg4: enqueue+pump + deliver to the client; collect the client's dup-ACKs.
        let mut dup_acks: [[u8; 1600]; 3] = [[0; 1600]; 3];
        let mut dup_len = [0usize; 3];
        for (i, dup) in dup_acks.iter_mut().enumerate() {
            assert_eq!(srv.enqueue(&[0x22u8 + i as u8; SEG]), SEG);
            let s = srv.pump_tx(100, &mut b);
            assert!(s > 0, "seg{} should go out", i + 2);
            let r = cli.on_ip(1, &b[..s], &mut a); // out-of-order -> client re-ACKs rcv_nxt
            assert!(r > 0, "client re-ACKs the out-of-order seg{}", i + 2);
            dup[..r].copy_from_slice(&a[..r]);
            dup_len[i] = r;
        }
        // Feed the 3 duplicate ACKs to the server. The first two must NOT retransmit; the
        // third must fast-retransmit seg1 (from snd_una) immediately.
        let r1 = srv.on_ip(1, &dup_acks[0][..dup_len[0]], &mut b);
        assert_eq!(r1, 0, "1st dup-ACK: no retransmit yet");
        assert_eq!(srv.dup_ack, 1);
        let r2 = srv.on_ip(1, &dup_acks[1][..dup_len[1]], &mut b);
        assert_eq!(r2, 0, "2nd dup-ACK: no retransmit yet");
        assert_eq!(srv.dup_ack, 2);
        let r3 = srv.on_ip(1, &dup_acks[2][..dup_len[2]], &mut b);
        assert!(r3 > 0, "3rd dup-ACK: fast-retransmit fires (emits a segment)");
        // The retransmit starts at the oldest unacked byte (snd_una unchanged, seg1).
        assert_eq!(srv.snd_una, una_before, "snd_una unmoved (nothing was truly acked)");
        // Deliver the fast-retransmitted seg1 to the client: now in-order, it fills the
        // hole (the out-of-order seg2..4 it buffered are absorbed behind it) and
        // cumulatively ACKs forward.
        let r = cli.on_ip(1, &b[..r3], &mut a);
        assert!(r > 0);
        let _ = srv.on_ip(1, &a[..r], &mut b);
        assert!(srv.snd_una != una_before, "the recovered seg1 advances snd_una");
    }

    #[test]
    fn rtt_estimator_tightens_rto_below_fixed_default() {
        // A steady low-RTT link should drive the estimated RTO well under the old fixed
        // 300 ms (down toward the LAN floor), so a lost segment recovers faster.
        let (mut cli, mut srv) = established_pair();
        let (mut a, mut b) = ([0u8; 1600], [0u8; 1600]);
        // Ten round-trips at ~10 ms RTT each: enqueue a chunk, pump, deliver, ACK back with
        // a +10 ms clock so the estimator sees a 10 ms sample.
        let mut now = 1000u32;
        for _ in 0..10 {
            srv.enqueue(&[0x5a; 500]);
            let s = srv.pump_tx(now, &mut b);
            assert!(s > 0);
            now = now.wrapping_add(10); // 10 ms later the ACK arrives
            let r = cli.on_ip(now, &b[..s], &mut a);
            cli.take_rx();
            assert!(r > 0);
            let _ = srv.on_ip(now, &a[..r], &mut b);
        }
        assert!(srv.rtt_valid, "estimator has samples");
        assert!(
            srv.rto_ms < RTO_INITIAL_MS,
            "estimated RTO {} ms should be < the fixed {} ms default",
            srv.rto_ms,
            RTO_INITIAL_MS
        );
        assert!(
            srv.rto_ms >= RTO_MIN_MS,
            "estimated RTO {} ms must respect the LAN floor {} ms",
            srv.rto_ms,
            RTO_MIN_MS
        );
    }

    #[test]
    fn karn_no_rtt_sample_off_a_retransmit() {
        // Karn's algorithm: an RTO retransmit must NOT feed the RTT estimator (the ACK is
        // ambiguous). After a go-back-N resend, the ACK of the resent bytes leaves the
        // estimator untouched; only genuinely new data resumes sampling.
        let (mut cli, mut srv) = established_pair();
        let (mut a, mut b) = ([0u8; 1600], [0u8; 1600]);
        srv.enqueue(&[0x5a; 500]);
        let s = srv.pump_tx(1000, &mut b); // seg goes out, RTT sample armed
        assert!(s > 0);
        assert_ne!(srv.rtt_at_ms, 0, "sample armed");
        assert!(!srv.rtt_valid);
        // No ACK; RTO fires -> go-back-N. Karn must drop the sample.
        let _ = srv.tick(1000 + RTO_MAX_MS + 1, &mut b);
        assert_eq!(srv.rtt_at_ms, 0, "Karn abandoned the in-flight sample on retransmit");
        // Now the resent bytes get ACKed. Because rtt_seq stayed at the old high-water and
        // the resend didn't re-arm, the estimator gets NO (bogus) sample from it.
        let r = cli.on_ip(1, &b[..s], &mut a);
        cli.take_rx();
        let _ = srv.on_ip(1, &a[..r], &mut b);
        assert!(!srv.rtt_valid, "no RTT sample was taken off the retransmitted segment");
    }

    #[test]
    fn dead_peer_still_torn_down_with_estimated_rto() {
        // The dead-peer teardown (MAX_RTO_RETRIES) must survive the RTT-estimated RTO: a
        // silent peer is still declared dead and the slot freed, regardless of how low the
        // estimator drove the RTO.
        let (mut cli, mut srv) = established_pair();
        let (mut a, mut b) = ([0u8; 1600], [0u8; 1600]);
        // Warm the estimator with a few RTTs so rto_ms is small.
        let mut now = 1000u32;
        for _ in 0..4 {
            srv.enqueue(&[1u8; 300]);
            let s = srv.pump_tx(now, &mut b);
            now = now.wrapping_add(8);
            let r = cli.on_ip(now, &b[..s], &mut a);
            cli.take_rx();
            let _ = srv.on_ip(now, &a[..r], &mut b);
        }
        assert!(srv.rto_ms < RTO_INITIAL_MS);
        // Now the peer vanishes mid-reply.
        srv.enqueue(b"final reply");
        let _ = srv.pump_tx(now, &mut b);
        for _ in 0..(MAX_RTO_RETRIES + 3) {
            now = now.wrapping_add(RTO_MAX_MS + 1);
            let _ = srv.tick(now, &mut b);
        }
        assert_eq!(srv.state, State::Done, "silent peer still torn down");
    }


    /// Segments `k` of a client->server stream of `n` `size`-byte segments (byte value =
    /// k + 1), built by the client's own send path.
    fn client_segments(cli: &mut TcpConn, n: usize, size: usize) -> ([[u8; 1600]; 6], [usize; 6]) {
        let mut segs = [[0u8; 1600]; 6];
        let mut lens = [0usize; 6];
        cli.peer_wnd = 16384;
        for k in 0..n {
            assert_eq!(cli.enqueue(&[k as u8 + 1; 1600][..size]), size);
            lens[k] = cli.pump_tx(10, &mut segs[k]);
            assert!(lens[k] > 0);
        }
        (segs, lens)
    }

    /// The SACK blocks (start, end) in an ACK we built, in order.
    fn sack_blocks(ip: &[u8]) -> ([(u32, u32); 4], usize) {
        let t = &ip[IP_HDR..];
        let off = ((t[12] >> 4) as usize) * 4;
        let mut out = [(0u32, 0u32); 4];
        let mut n = 0;
        let mut i = TCP_HDR;
        while i < off {
            match t[i] {
                0 => break,
                1 => i += 1,
                5 => {
                    let len = t[i + 1] as usize;
                    let mut j = i + 2;
                    while j + 8 <= i + len {
                        let a = u32::from_be_bytes([t[j], t[j + 1], t[j + 2], t[j + 3]]);
                        let b = u32::from_be_bytes([t[j + 4], t[j + 5], t[j + 6], t[j + 7]]);
                        out[n] = (a, b);
                        n += 1;
                        j += 8;
                    }
                    i += len;
                }
                _ => i += t[i + 1] as usize,
            }
        }
        (out, n)
    }

    #[test]
    fn out_of_order_segments_are_buffered_and_sacked() {
        // A lost segment must cost only itself: the later segments that arrive past the
        // hole are kept (and SACKed) and delivered the moment the hole is filled — the old
        // receiver discarded them, forcing the sender to resend the whole window.
        let (mut cli, mut srv) = established_pair();
        let mut ack = [0u8; 1600];
        assert!(srv.peer_sack, "the client's SYN carried SACK-permitted");
        let base = srv.rcv_nxt;
        let (segs, lens) = client_segments(&mut cli, 4, 500);
        // seg0 lost; seg1..3 arrive.
        for k in 1..4 {
            let r = srv.on_ip(20, &segs[k][..lens[k]], &mut ack);
            assert!(r > 0, "every data segment is ACKed");
            assert_eq!(srv.rcv_nxt, base, "nothing in order yet");
            let (blocks, nb) = sack_blocks(&ack[..r]);
            assert_eq!(nb, 1, "one merged span");
            assert_eq!(blocks[0], (base + 500, base + 500 * (k as u32 + 1)));
        }
        assert_eq!(srv.rx_data().len(), 0);
        assert_eq!(srv.stats.rx_ooo, 3);
        // The retransmitted seg0 fills the hole: all 2000 bytes are delivered in order.
        let r = srv.on_ip(30, &segs[0][..lens[0]], &mut ack);
        assert!(r > 0);
        assert_eq!(srv.rcv_nxt, base + 2000);
        let d = srv.rx_data();
        assert_eq!(d.len(), 2000);
        for k in 0..4 {
            assert!(d[k * 500..(k + 1) * 500].iter().all(|&b| b == k as u8 + 1), "seg{k} in place");
        }
        assert_eq!(sack_blocks(&ack[..r]).1, 0, "no SACK once nothing is out of order");
    }

    #[test]
    fn two_holes_report_the_newest_span_first_and_drain_through_partial_reads() {
        let (mut cli, mut srv) = established_pair();
        let mut ack = [0u8; 1600];
        let base = srv.rcv_nxt;
        let (segs, lens) = client_segments(&mut cli, 6, 300);
        // Deliver 0, then 2, then 4: holes at 1 and 3.
        srv.on_ip(1, &segs[0][..lens[0]], &mut ack);
        srv.on_ip(1, &segs[2][..lens[2]], &mut ack);
        let r = srv.on_ip(1, &segs[4][..lens[4]], &mut ack);
        let (blocks, nb) = sack_blocks(&ack[..r]);
        assert_eq!(nb, 2);
        assert_eq!(blocks[0], (base + 1200, base + 1500), "newest span first");
        assert_eq!(blocks[1], (base + 600, base + 900));
        // The app reads part of the in-order data: the buffered spans must move with it.
        srv.take_rx_n(100);
        assert_eq!(srv.rx_data().len(), 200);
        srv.on_ip(1, &segs[1][..lens[1]], &mut ack); // fills hole 1 -> 0..900 contiguous
        assert_eq!(srv.rcv_nxt, base + 900);
        srv.on_ip(1, &segs[3][..lens[3]], &mut ack); // fills hole 3 -> through 1500
        srv.on_ip(1, &segs[5][..lens[5]], &mut ack);
        assert_eq!(srv.rcv_nxt, base + 1800);
        let d = srv.rx_data();
        assert_eq!(d.len(), 1700);
        assert!(d[..200].iter().all(|&b| b == 1));
        for k in 1..6 {
            let o = 200 + (k - 1) * 300;
            assert!(d[o..o + 300].iter().all(|&b| b == k as u8 + 1), "seg{k} in place");
        }
    }

    #[test]
    fn retransmit_overlapping_the_received_edge_is_trimmed() {
        // A resent segment that starts before rcv_nxt but extends past it delivers its new
        // tail (the old receiver dropped it whole, since seq != rcv_nxt).
        let (mut cli, mut srv) = established_pair();
        let mut ack = [0u8; 1600];
        let base = srv.rcv_nxt;
        let (segs, lens) = client_segments(&mut cli, 1, 500);
        // Pretend the first 200 bytes were already delivered.
        let t = &segs[0][IP_HDR + TCP_HDR..lens[0]];
        srv.accept_data(base, &t[..200]);
        assert_eq!(srv.rcv_nxt, base + 200);
        srv.on_ip(1, &segs[0][..lens[0]], &mut ack);
        assert_eq!(srv.rcv_nxt, base + 500);
        assert_eq!(srv.rx_data().len(), 500);
        assert_eq!(srv.stats.rx_dup, 0);
    }

    #[test]
    fn out_of_order_data_beyond_the_window_is_dropped() {
        let (_cli, mut srv) = established_pair();
        let base = srv.rcv_nxt;
        srv.accept_data(base.wrapping_add(RX_BUF as u32), &[7u8; 100]);
        assert_eq!(srv.ooo_n, 0);
        // Partly inside: only the in-window part is kept.
        srv.accept_data(base.wrapping_add(RX_BUF as u32 - 50), &[7u8; 100]);
        assert_eq!(srv.ooo_n, 1);
        assert_eq!(srv.ooo[0], (base + RX_BUF as u32 - 50, base + RX_BUF as u32));
    }

    #[test]
    fn peer_window_honours_its_window_scale() {
        // A Linux client announces wscale 7 in its SYN; its later window fields are in
        // 128-byte units, so a raw 501 is a ~64 KB window, not 501 bytes.
        let srv_ip = [10, 0, 0, 2];
        let mut srv = TcpConn::listen(srv_ip, 443, 9000);
        let mut syn = [0u8; 64];
        let mut out = [0u8; 128];
        // IPv4 + TCP SYN with options MSS, SACK-permitted, wscale 7.
        syn[0] = 0x45;
        syn[9] = 6;
        syn[12..16].copy_from_slice(&[10, 0, 0, 1]);
        syn[16..20].copy_from_slice(&srv_ip);
        let t = &mut syn[IP_HDR..];
        t[0..2].copy_from_slice(&5000u16.to_be_bytes());
        t[2..4].copy_from_slice(&443u16.to_be_bytes());
        t[4..8].copy_from_slice(&77u32.to_be_bytes());
        t[12] = (32 / 4) << 4;
        t[13] = SYN;
        t[14..16].copy_from_slice(&64240u16.to_be_bytes());
        t[20..32].copy_from_slice(&[2, 4, 0x05, 0xb4, 4, 2, 3, 3, 7, 1, 1, 1]);
        fill_checksums(&mut syn[..IP_HDR + 32]);
        let r = srv.on_ip(1, &syn[..IP_HDR + 32], &mut out);
        assert!(r > 0);
        assert_eq!(srv.peer_wscale, 7);
        assert!(srv.peer_sack);
        // Final ACK with a raw window of 501.
        let mut a = [0u8; 40];
        a[0] = 0x45;
        a[9] = 6;
        a[12..16].copy_from_slice(&[10, 0, 0, 1]);
        a[16..20].copy_from_slice(&srv_ip);
        let t = &mut a[IP_HDR..];
        t[0..2].copy_from_slice(&5000u16.to_be_bytes());
        t[2..4].copy_from_slice(&443u16.to_be_bytes());
        t[4..8].copy_from_slice(&78u32.to_be_bytes());
        t[8..12].copy_from_slice(&srv.snd_nxt.to_be_bytes());
        t[12] = 5 << 4;
        t[13] = ACK;
        t[14..16].copy_from_slice(&501u16.to_be_bytes());
        fill_checksums(&mut a[..40]);
        srv.on_ip(2, &a[..40], &mut out);
        assert_eq!(srv.state, State::Established);
        assert_eq!(srv.peer_wnd, 501 << 7);
    }

    #[test]
    fn tail_loss_probe_resends_a_lone_lost_reply_well_before_the_rto() {
        // One small reply in flight and no ACK: there are no later segments to elicit
        // dup-ACKs, so only a probe (or the >= 120 ms RTO) can recover it.
        let (mut cli, mut srv) = established_pair();
        let (mut a, mut b) = ([0u8; 1600], [0u8; 1600]);
        let mut now = 1000u32;
        for _ in 0..4 {
            // warm the RTT estimator at ~4 ms
            srv.enqueue(&[1u8; 60]);
            let s = srv.pump_tx(now, &mut b);
            now += 4;
            let r = cli.on_ip(now, &b[..s], &mut a);
            cli.take_rx();
            srv.on_ip(now, &a[..r], &mut b);
        }
        assert!(srv.rto_ms >= RTO_MIN_MS);
        srv.enqueue(b"pong");
        let s = srv.pump_tx(now, &mut b);
        assert!(s > 0); // lost on the air
        let pto = (srv.srtt_8 / 4).max(2) + TLP_ACK_DELAY_MS;
        assert!(pto < srv.rto_ms);
        assert_eq!(srv.tick(now + pto - 1, &mut b), 0, "not before the PTO");
        let p = srv.tick(now + pto, &mut b);
        assert!(p > 0, "the probe goes out at the PTO");
        assert_eq!(&b[IP_HDR + TCP_HDR..p], b"pong");
        assert_eq!(srv.stats.tlp, 1);
        assert_eq!(srv.sent, 4, "no go-back-N rewind");
        assert_eq!(srv.tick(now + pto + 5, &mut b), 0, "one probe per flight");
        // The probe arrives; its ACK clears the flight and re-arms probing.
        let r = cli.on_ip(now + pto + 4, &b[..p], &mut a);
        assert_eq!(cli.rx_data(), b"pong");
        srv.on_ip(now + pto + 4, &a[..r], &mut b);
        assert_eq!(srv.sent, 0);
        assert!(!srv.tlp_done);
        assert_eq!(srv.stats.rto, 0, "recovered without an RTO");
    }

    impl TcpConn {
        // Test helper: given A's SYN, produce a SYN-ACK from B.
        fn synack_for(&mut self, syn_ip: &[u8], out: &mut [u8]) -> usize {
            let ihl = ((syn_ip[0] & 0x0f) as usize) * 4;
            let tcp = &syn_ip[ihl..];
            let seq = u32::from_be_bytes([tcp[4], tcp[5], tcp[6], tcp[7]]);
            self.rcv_nxt = seq.wrapping_add(1);
            self.state = State::Established;
            self.build(SYN | ACK, self.snd_nxt, &[], out)
        }
    }

    /// xorshift32: a fixed-seed PRNG so the lossy-link property test is deterministic.
    struct Rng(u32);
    impl Rng {
        fn next(&mut self) -> u32 {
            let mut x = self.0;
            x ^= x << 13;
            x ^= x >> 17;
            x ^= x << 5;
            self.0 = x;
            x
        }
        fn below(&mut self, n: u32) -> u32 {
            self.next() % n.max(1)
        }
    }

    /// Byte `i` of the test stream: a pattern with no short period, so a byte delivered at
    /// the wrong offset (twice, out of order, or across a gap) never matches by accident.
    fn stream_byte(i: u32) -> u8 {
        let x = i.wrapping_mul(0x9e37_79b1);
        (x >> 24) as u8 ^ (i >> 8) as u8
    }

    /// One lossy-link run: a sender streams `total` bytes at `srv` through a link that drops,
    /// reorders, duplicates and re-segments (retransmits with different boundaries, partial
    /// overlaps of what the receiver holds, probes past its window), while the app reads at
    /// random sizes and sometimes stalls long enough to close the window. The byte stream
    /// the app reads must be exactly the sent stream, and all of it must arrive.
    fn lossy_link_run(seed: u32, total: u32, delay_ack: bool) -> TcpStats {
        let (mut cli, mut srv) = established_pair();
        srv.delay_ack = delay_ack;
        let mut rng = Rng(seed);
        let base = srv.rcv_nxt;
        // The peer's view of the receiver: highest cumulative ACK and advertised right edge.
        let mut acked = 0u32;
        let mut right = RX_BUF as u32;
        // In-flight datagrams on the "air", delivered in random order.
        const AIR: usize = 12;
        let mut air = [[0u8; 1600]; AIR];
        let mut air_len = [0usize; AIR];
        let mut n_air = 0usize;
        let mut got = 0u32; // stream bytes the app has read
        let mut stalled = 0u32; // app read-stall steps left
        let mut ack = [0u8; 1600];
        let mut steps = 0u32;
        while got < total {
            steps += 1;
            assert!(steps < 400_000, "seed {seed:#x}: no progress (got {got}/{total})");
            // Sender: put a segment on the air. Usually new-ish data from just past the
            // cumulative ACK, sometimes a re-segmented retransmit that straddles the ACK
            // point, sometimes a few bytes past the advertised window.
            if n_air < AIR && rng.below(3) != 0 {
                let back = if rng.below(4) == 0 { rng.below(600) } else { 0 };
                let start = acked.saturating_sub(back) + rng.below((right - acked).max(1) + 200);
                let start = start.min(total.saturating_sub(1));
                let len = (1 + rng.below(1400)).min(total - start);
                let mut data = [0u8; 1400];
                for (k, b) in data[..len as usize].iter_mut().enumerate() {
                    *b = stream_byte(start + k as u32);
                }
                let n = cli.build(PSH | ACK, base.wrapping_add(start), &data[..len as usize], &mut air[n_air]);
                air_len[n_air] = n;
                n_air += 1;
            }
            // Link: deliver (maybe duplicated), drop, or hold a random in-flight datagram.
            if n_air > 0 && rng.below(4) != 0 {
                let i = rng.below(n_air as u32) as usize;
                let fate = rng.below(10);
                if fate >= 3 {
                    let r = srv.on_ip(steps, &air[i][..air_len[i]], &mut ack);
                    if r > 0 {
                        let t = &ack[IP_HDR..r];
                        let a = u32::from_be_bytes([t[8], t[9], t[10], t[11]]).wrapping_sub(base);
                        let w = ((t[14] as u32) << 8) | t[15] as u32;
                        if seq_gt(a, acked) {
                            acked = a;
                        }
                        right = right.max(a + w);
                    }
                }
                if fate != 9 {
                    // Not duplicated: the datagram leaves the air.
                    n_air -= 1;
                    air[i] = air[n_air];
                    air_len[i] = air_len[n_air];
                }
            }
            // App: read a random amount, or stall (lets the window fill and close).
            if stalled > 0 {
                stalled -= 1;
            } else if rng.below(40) == 0 {
                stalled = rng.below(300);
            } else {
                let d = srv.rx_data();
                let want = (rng.below(1800) as usize).min(d.len());
                for (k, &b) in d[..want].iter().enumerate() {
                    assert_eq!(
                        b,
                        stream_byte(got + k as u32),
                        "seed {seed:#x}: stream byte {} corrupted (step {steps})",
                        got + k as u32
                    );
                }
                got += want as u32;
                srv.take_rx_n(want);
                // A drained window is announced (window_ack), as the transport does.
                let w = srv.window_ack(&mut ack);
                if w > 0 {
                    let t = &ack[IP_HDR..w];
                    let a = u32::from_be_bytes([t[8], t[9], t[10], t[11]]).wrapping_sub(base);
                    let win = ((t[14] as u32) << 8) | t[15] as u32;
                    right = right.max(a + win);
                }
            }
            // End of the transport's pass: a deferred ACK goes out (ack_flush), lost or not.
            let f = srv.ack_flush(&mut ack);
            if f > 0 && rng.below(10) >= 3 {
                let t = &ack[IP_HDR..f];
                let a = u32::from_be_bytes([t[8], t[9], t[10], t[11]]).wrapping_sub(base);
                let win = ((t[14] as u32) << 8) | t[15] as u32;
                if seq_gt(a, acked) {
                    acked = a;
                }
                right = right.max(a + win);
            }
            // The peer may also learn the window from a later ACK; keep it honest.
            right = right.max(srv.rcv_nxt.wrapping_sub(base) + (RX_BUF - srv.rx_len) as u32);
        }
        assert_eq!(srv.rcv_nxt.wrapping_sub(base), total, "seed {seed:#x}");
        srv.stats
    }

    /// Lossy Wi-Fi regression (hitl-rig-4/5 video_latency_netstack: the inbound TLS stream
    /// arrived misaligned under loss/reorder, mbedtls read garbage record lengths and the
    /// device closed the connection). Deterministic: fixed seeds, logical steps.
    #[test]
    fn lossy_link_delivers_the_exact_byte_stream() {
        let mut agg = TcpStats::default();
        for seed in 1..=300u32 {
            let s = lossy_link_run(seed.wrapping_mul(0x2545_f491) | 1, 60_000, false);
            agg.rx_ooo += s.rx_ooo;
            agg.rx_dup += s.rx_dup;
            agg.rx_trunc += s.rx_trunc;
            agg.zero_wnd += s.zero_wnd;
        }
        // The run must actually exercise the paths it is guarding.
        assert!(agg.rx_ooo > 1000 && agg.rx_dup > 1000, "{agg:?}");
        assert!(agg.rx_trunc > 0 && agg.zero_wnd > 0, "{agg:?}");
    }

    /// The same lossy link with delayed ACKs (the C6 transport's setting): every byte still
    /// arrives in order, and ACKs really are deferred and folded.
    #[test]
    fn lossy_link_delivers_the_exact_byte_stream_with_delayed_acks() {
        let mut agg = TcpStats::default();
        for seed in 1..=300u32 {
            let s = lossy_link_run(seed.wrapping_mul(0x2545_f491) | 1, 60_000, true);
            agg.rx_dup += s.rx_dup;
            agg.ack_deferred += s.ack_deferred;
            agg.ack_flushed += s.ack_flushed;
        }
        assert!(agg.rx_dup > 1000 && agg.ack_deferred > 1000, "{agg:?}");
        assert!(agg.ack_flushed < agg.ack_deferred, "{agg:?}");
    }
}
