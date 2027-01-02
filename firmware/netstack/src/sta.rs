//! Full WPA2-PSK STA connection flow — composes the MLME (open auth + assoc), the
//! WPA2 supplicant (4-way handshake), and CCMP (data encrypt/decrypt) into one
//! allocation-free state machine. This is what replaces the vendor STA path: hand
//! it received management + EAPOL frames and it drives the association to a keyed,
//! Connected state; then it CCMP-protects the data plane (payloads to/from lwIP).

use crate::ccmp::{ccmp_decap, ccmp_encap, AesUnwrap};
use crate::mlme::{subtype, Mac, StaMlme, StaState};
use crate::rx::Buf;
use crate::wpa::{pmk as derive_pmk, Nonce, Step, Supplicant};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Phase {
    Idle,
    Authenticating,
    Associating,
    FourWay,
    Connected,
    Failed,
}

/// What a fed frame produced.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Out {
    None,
    Send(usize),  // a response of this length is in `out`
    Connected,    // handshake done; keys installed
}

pub struct Sta {
    mlme: StaMlme,
    sup: Supplicant,
    ap: Mac,
    self_mac: Mac,
    phase: Phase,
    tx_pn: u64,
    have_keys: bool,
    /// The open DHCP request's number, 0 without one ([`Sta::dhcp_ask`]).
    dhcp_ask: u32,
    last_tx: [u8; 128],
    last_tx_len: usize,
}

impl Sta {
    /// Build an STA for `ssid`/`passphrase`, connecting to `ap` as `self_mac`.
    /// `snonce` is this station's nonce for the handshake (from an RNG).
    pub fn new(ssid: &[u8], passphrase: &[u8], ap: Mac, self_mac: Mac, snonce: Nonce) -> Self {
        let pmk = derive_pmk(passphrase, ssid);
        Self::from_pmk(pmk, ap, self_mac, snonce)
    }

    /// Build an STA from an already-derived PMK. The PMK is the expensive part (PBKDF2 c=4096,
    /// ~1.8s); deriving it incrementally off the hot path and passing it here keeps the transport
    /// loop responsive (BLE link alive) through the join. See `wpa::PmkDeriv`.
    pub fn from_pmk(pmk: [u8; 32], ap: Mac, self_mac: Mac, snonce: Nonce) -> Self {
        Sta {
            mlme: StaMlme::new(),
            sup: Supplicant::new(pmk, ap, self_mac, snonce),
            ap,
            self_mac,
            phase: Phase::Idle,
            tx_pn: 1,
            have_keys: false,
            dhcp_ask: 0,
            last_tx: [0; 128],
            last_tx_len: 0,
        }
    }

    pub fn phase(&self) -> Phase {
        self.phase
    }

    /// Begin: send the open-auth request.
    pub fn connect(&mut self, out: &mut Buf<256>) -> Out {
        match self.mlme.connect(self.ap, self.self_mac, out) {
            Ok(()) => {
                self.phase = Phase::Authenticating;
                Out::Send(out.len())
            }
            Err(_) => {
                self.phase = Phase::Failed;
                Out::None
            }
        }
    }

    /// Feed a received management frame (auth / assoc-resp / deauth).
    pub fn on_mgmt(&mut self, st: u8, src: Mac, status: u16, out: &mut Buf<256>) -> Out {
        if self.mlme.on_mgmt(st, src, status, self.self_mac, out).is_err() {
            self.phase = Phase::Failed;
            return Out::None;
        }
        match self.mlme.state {
            StaState::Associating => {
                self.phase = Phase::Associating;
                Out::Send(out.len())
            }
            StaState::Associated => {
                // Association complete; await the authenticator's message 1.
                self.phase = Phase::FourWay;
                Out::None
            }
            StaState::Idle if st == subtype::DEAUTH => {
                self.phase = Phase::Idle;
                self.have_keys = false;
                Out::None
            }
            _ => Out::None,
        }
    }

    /// Feed a received EAPOL-Key frame (the 4-way handshake). On completion the
    /// pairwise key is installed and the phase becomes Connected.
    pub fn on_eapol(&mut self, frame: &[u8]) -> Out {
        let mut reply: Buf<128> = Buf::new();
        match self.sup.on_eapol(frame, &AesUnwrap, &mut reply) {
            Step::Send(n) => Out::Send(self.stash(&reply.as_slice()[..n])),
            Step::Installed => {
                self.stash(reply.as_slice()); // M4
                self.have_keys = true;
                self.phase = Phase::Connected;
                Out::Connected
            }
            _ => Out::None,
        }
    }

    /// The AP repeats message 3 on a link we think is up ([`Supplicant::on_m3_again`]): the
    /// length of the message 4 to send again (in `last_tx`), or 0. The packet number runs on.
    pub fn on_m3_again(&mut self, frame: &[u8]) -> usize {
        let mut reply: Buf<128> = Buf::new();
        match self.sup.on_m3_again(frame, &mut reply) {
            Some(n) => self.stash(&reply.as_slice()[..n]),
            None => 0,
        }
    }

    /// Diagnostic passthrough: how would the supplicant parse/verify `frame`?
    pub fn diag_eapol(&self, frame: &[u8]) -> u32 {
        self.sup.diag(frame)
    }

    /// The installed pairwise temporal key (CCMP TK), valid once Connected. Used to
    /// program the hardware crypto key slot for HW encrypt/decrypt + auto-ACK.
    pub fn tk(&self) -> [u8; 16] {
        self.sup.ptk().tk
    }

    #[cfg(test)]
    pub fn tk_for_test(&self) -> [u8; 16] {
        self.sup.ptk().tk
    }
    /// Length of the installed group key (16 for CCMP; 0 before message 3).
    pub fn gtk_len(&self) -> usize {
        self.sup.gtk().len()
    }
    #[cfg(test)]
    pub fn gtk_for_test(&self) -> &[u8] {
        self.sup.gtk()
    }

    // The EAPOL reply is built into a local Buf<128>; hand it back to the caller
    // via `last_tx` so the caller's fixed buffer stays the single source.
    fn stash(&mut self, bytes: &[u8]) -> usize {
        let n = bytes.len().min(self.last_tx.len());
        self.last_tx[..n].copy_from_slice(&bytes[..n]);
        self.last_tx_len = n;
        n
    }

    /// The bytes of the most recent EAPOL/data frame the STA produced.
    pub fn last_tx(&self) -> &[u8] {
        &self.last_tx[..self.last_tx_len]
    }

    /// CCMP-encrypt an outbound data frame (header + payload -> protected MPDU)
    /// with the installed pairwise key, incrementing the TX packet number.
    pub fn encrypt_data(&mut self, hdr: &[u8], payload: &[u8], out: &mut [u8]) -> usize {
        if !self.have_keys {
            return 0;
        }
        let pn = self.tx_pn;
        self.tx_pn += 1;
        let tk = self.sup.ptk().tk;
        ccmp_encap(hdr, &tk, pn, 0, payload, out)
    }

    /// [`Sta::encrypt_data`] in place (`ccmp::ccmp_encap_in_place`): the payload is
    /// already at `frame[ccmp_body_offset(hdr)..][..plen]`; the protected MPDU is built
    /// around it in `frame`. Returns its length (0 without keys or if it doesn't fit).
    pub fn encrypt_data_in_place(&mut self, hdr: &[u8], frame: &mut [u8], plen: usize) -> usize {
        if !self.have_keys {
            return 0;
        }
        let pn = self.tx_pn;
        let tk = self.sup.ptk().tk;
        let n = crate::ccmp::ccmp_encap_in_place(hdr, &tk, pn, 0, frame, plen);
        if n > 0 {
            self.tx_pn += 1;
        }
        n
    }

    /// The lamp asks for an address with this request number, drawn just now (0: it has one).
    pub fn dhcp_ask(&mut self, xid: u32) {
        self.dhcp_ask = xid;
    }

    /// Group frames left out although the access point sent them, none being good so far: the
    /// lamp may get no broadcasts ([`crate::rxpn`]).
    pub fn group_refused(&self) -> u8 {
        self.sup.rx_groups[0].refused()
    }

    /// CCMP-verify + decrypt an inbound protected data frame into `out`.
    ///
    /// Group-addressed frames (multicast/broadcast — addr1's I/G bit set, e.g. a
    /// broadcast DHCP OFFER, ARP, or IPv4/IPv6 multicast) are encrypted with the GTK,
    /// NOT the pairwise key. Decrypting them with the PTK fails the MIC, so they were
    /// silently dropped — invisible on an AP that unicasts the DHCP reply (the rig's
    /// dnsmasq), but fatal on one that broadcasts it. Select the key by frame type.
    ///
    /// A frame counts once ([`crate::rxpn`]).
    pub fn decrypt_data(&mut self, frame: &[u8], out: &mut [u8]) -> Option<usize> {
        if !self.have_keys {
            return None;
        }
        // 802.11 addr1 (the receiver address) starts at byte 4; its LSB is the I/G bit.
        let group = frame.len() > 4 && frame[4] & 0x01 != 0;
        if group {
            // The key the AP sent it under: during a group key change both the old and the
            // new id are in use. An id we hold no key for is dropped (the link stays up).
            let slot = self.sup.group_slot(crate::ccmp::ccmp_key_id(frame)?)?;
            let gk = self.sup.groups[slot].key;
            if !self.sup.rx_groups[slot].fresh(frame) {
                if !self.sup.rx_groups[slot].unheard() {
                    return None;
                }
                let (n, _) = ccmp_decap(frame, &gk, out)?;
                let ours = crate::rxpn::about_our_request(&out[..n], self.dhcp_ask, &self.self_mac);
                return self.sup.rx_groups[slot].old_but(frame, ours).then_some(n);
            }
            let (n, _) = ccmp_decap(frame, &gk, out)?;
            self.sup.rx_groups[slot].note(frame);
            return Some(n);
        }
        if !self.sup.rx_pair.fresh(frame) {
            return None;
        }
        let tk = self.sup.ptk().tk;
        let (n, _) = ccmp_decap(frame, &tk, out)?;
        self.sup.rx_pair.note(frame);
        Some(n)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wpa::hmac_sha1;

    const AP: Mac = [0xa0, 0xa1, 0xa2, 0xa3, 0xa4, 0xa5];
    const STA: Mac = [0xb0, 0xb1, 0xb2, 0xb3, 0xb4, 0xb5];

    // Minimal EAPOL-Key frame builder (matches wpa.rs field offsets).
    fn eapol(key_info: u16, nonce: &[u8; 32], mic: Option<&[u8; 16]>) -> [u8; 99] {
        let mut f = [0u8; 99];
        f[0] = 0x02;
        f[1] = 0x03;
        f[2..4].copy_from_slice(&95u16.to_be_bytes());
        f[4] = 0x02;
        f[5..7].copy_from_slice(&key_info.to_be_bytes());
        f[7..9].copy_from_slice(&16u16.to_be_bytes());
        f[4 + 13..4 + 45].copy_from_slice(nonce);
        if let Some(m) = mic {
            f[4 + 77..4 + 93].copy_from_slice(m);
        }
        f
    }

    /// The messages an AP with the right PMK sends, and its keys.
    struct Peer {
        ptk: crate::wpa::Ptk,
    }
    impl Peer {
        fn m1(nonce: u8, replay: u8) -> Vec<u8> {
            let mut m: Buf<256> = Buf::new();
            crate::wpa::build_eapol_key(0x008a, &[nonce; 32], &[0, 0, 0, 0, 0, 0, 0, replay], &[], None, &mut m).unwrap();
            m.as_slice().to_vec()
        }
        fn new(nonce: u8) -> Peer {
            Peer { ptk: crate::wpa::derive_ptk(&[7; 32], &AP, &STA, &[nonce; 32], &[3; 32]) }
        }
        fn msg(&self, info: u16, nonce: u8, replay: u8, gtk: u8) -> Vec<u8> {
            let mut kde = [gtk; 24];
            kde[..8].copy_from_slice(&[0xdd, 22, 0, 0x0f, 0xac, 1, 1, 0]);
            let mut w = [0u8; 32];
            let n = crate::ccmp::aes_wrap(&self.ptk.kek, &kde, &mut w);
            let mut m: Buf<256> = Buf::new();
            crate::wpa::build_eapol_key(info, &[nonce; 32], &[0, 0, 0, 0, 0, 0, 0, replay], &w[..n], Some(&self.ptk.kck), &mut m).unwrap();
            m.as_slice().to_vec()
        }
        fn m3(&self, nonce: u8, replay: u8) -> Vec<u8> {
            self.msg(0x13ca, nonce, replay, 0x44)
        }
        fn group(&self, replay: u8, gtk: u8) -> Vec<u8> {
            self.msg(0x1382, 0, replay, gtk)
        }
        fn joined() -> (Sta, Peer) {
            let mut sta = Sta::from_pmk([7; 32], AP, STA, [3; 32]);
            let p = Peer::new(9);
            assert!(matches!(sta.on_eapol(&Peer::m1(9, 1)), Out::Send(_)));
            assert_eq!(sta.on_eapol(&p.m3(9, 2)), Out::Connected);
            (sta, p)
        }
    }

    #[test]
    fn message_3_counts_once() {
        let (mut sta, p) = Peer::joined();
        let mut f = [0u8; 128];
        let h = [8u8; 24];
        for _ in 0..5 {
            sta.encrypt_data(&h, b"x", &mut f);
        }
        let (pn, tk) = (sta.tx_pn, sta.tk());
        sta.on_m3_again(&p.m3(9, 2));
        sta.on_eapol(&p.m3(9, 2));
        assert_eq!((sta.tx_pn, sta.tk()), (pn, tk));
        assert_eq!(sta.gtk_for_test(), &[0x44; 16]);
    }

    #[test]
    fn group_keys_need_the_pairwise_key() {
        // Before the handshake.
        let zero = Peer { ptk: crate::wpa::Ptk::default() };
        let mut sta = Sta::from_pmk([7; 32], AP, STA, [3; 32]);
        assert_eq!(sta.on_eapol(&zero.group(1, 0x66)), Out::None);
        assert_eq!(sta.on_eapol(&Peer::m1(9, 1)), Out::Send(121));
        assert_eq!(sta.on_eapol(&Peer::new(9).group(2, 0x66)), Out::None); // right key, too early
        assert_eq!(sta.gtk_len(), 0);
        let (mut sta, _) = Peer::joined();
        assert_eq!(sta.on_eapol(&zero.group(3, 0x66)), Out::None);
        assert_eq!(sta.gtk_for_test(), &[0x44; 16]);
    }

    #[test]
    fn the_newer_group_key_stays() {
        let (mut sta, p) = Peer::joined();
        let old = p.group(3, 0x55);
        assert!(matches!(sta.on_eapol(&old), Out::Send(_)));
        assert!(matches!(sta.on_eapol(&p.group(4, 0x56)), Out::Send(_)));
        sta.on_eapol(&old);
        assert_eq!(sta.gtk_for_test(), &[0x56; 16]);
    }

    /// Another message 1 in the middle: the link
    /// opens with the AP's own message 3 for the last nonce.
    #[test]
    fn a_second_message_1() {
        let mut sta = Sta::from_pmk([7; 32], AP, STA, [3; 32]);
        let p = Peer::new(9);
        sta.on_eapol(&Peer::m1(9, 1));
        sta.on_eapol(&Peer::m1(0x77, 2));
        assert_eq!(sta.on_eapol(&p.m3(9, 3)), Out::None);
        sta.on_eapol(&Peer::m1(9, 4)); // the AP starts over
        assert_eq!(sta.on_eapol(&p.m3(9, 5)), Out::Connected);
    }

    /// On a link that is up a message 1 moves nothing: its key is a proposal.
    #[test]
    fn a_message_1_on_a_live_link_keeps_the_keys() {
        let (mut sta, _) = Peer::joined();
        let tk = sta.tk();
        sta.on_eapol(&Peer::m1(0x77, 9));
        assert_eq!(sta.tk(), tk);
    }

    /// A data frame from the access point: `to` us or a group, `tid` None without a class.
    fn from_ap(key: &[u8; 16], to: Mac, tid: Option<u8>, pn: u64) -> Vec<u8> {
        let mut h = vec![if tid.is_some() { 0x88 } else { 8 }, 0x42];
        h.resize(24, 0);
        h[4..10].copy_from_slice(&to);
        h[10..16].copy_from_slice(&AP);
        h.extend(tid.iter().flat_map(|t| [*t, 0]));
        let mut f = vec![0u8; 128];
        let n = ccmp_encap(&h, key, pn, to[0] & 1, b"once", &mut f); // the group key has id 1
        f.truncate(n);
        f
    }
    fn takes(sta: &mut Sta, f: &[u8]) -> bool {
        sta.decrypt_data(f, &mut [0u8; 128]) == Some(4)
    }
    impl Peer {
        /// A group rekey whose Key RSC says `rsc` was the last packet number.
        fn group_from(&self, replay: u8, gtk: u8, rsc: u64) -> Vec<u8> {
            let mut m = self.group(replay, gtk);
            m[4 + 61..4 + 69].copy_from_slice(&rsc.to_le_bytes());
            m[4 + 77..4 + 93].fill(0);
            let mut mic = [0u8; 20];
            hmac_sha1(&self.ptk.kck, &[&m[..]], &mut mic);
            m[4 + 77..4 + 93].copy_from_slice(&mic[..16]);
            m
        }
    }
    const ALL: Mac = [0xff; 6];

    #[test]
    fn a_data_frame_counts_once() {
        let (mut sta, p) = Peer::joined();
        for (key, to, tid) in [(p.ptk.tk, STA, None), (p.ptk.tk, STA, Some(6)), ([0x44; 16], ALL, None)] {
            let f = from_ap(&key, to, tid, 5);
            assert!(takes(&mut sta, &f));
            for _ in 0..3 {
                assert!(!takes(&mut sta, &f), "{to:?} {tid:?}");
            }
            assert!(takes(&mut sta, &from_ap(&key, to, tid, 6)));
            assert!(!takes(&mut sta, &f));
        }
    }

    /// One row of numbers, sent from several queues: a class that waited is not old.
    #[test]
    fn each_traffic_class_counts_for_itself() {
        let (mut sta, p) = Peer::joined();
        for (tid, pn) in [(Some(6), 900), (Some(1), 3), (Some(0), 40), (Some(6), 901), (Some(1), 4), (None, 41)] {
            assert!(takes(&mut sta, &from_ap(&p.ptk.tk, STA, tid, pn)), "{tid:?} {pn}");
        }
        for (tid, pn) in [(Some(6), 900), (Some(1), 3), (Some(0), 40), (None, 41), (Some(0), 41)] {
            assert!(!takes(&mut sta, &from_ap(&p.ptk.tk, STA, tid, pn)), "{tid:?} {pn}");
        }
    }

    /// The transport tries a frame at up to five lengths.
    #[test]
    fn a_wrong_mic_is_not_counted() {
        let (mut sta, p) = Peer::joined();
        for (key, to) in [(p.ptk.tk, STA), ([0x44; 16], ALL)] {
            let mut bad_mic = from_ap(&key, to, None, 0xffff_ffff_ffff);
            let last = bad_mic.len() - 1;
            bad_mic[last] ^= 1;
            assert!(!takes(&mut sta, &bad_mic));
            let mut padded = from_ap(&key, to, None, 2);
            padded.push(0);
            assert!(!takes(&mut sta, &padded));
            padded.pop();
            assert!(takes(&mut sta, &padded));
        }
    }

    #[test]
    fn group_frames_a_little_out_of_order_are_taken_once() {
        let (mut sta, _) = Peer::joined();
        let g = |pn| from_ap(&[0x44; 16], ALL, None, pn);
        for pn in [1, 3, 2, 40, 9, 8, 100] {
            assert!(takes(&mut sta, &g(pn)), "{pn}");
        }
        for pn in [1, 2, 3, 8, 9, 40, 67, 100] {
            assert!(!takes(&mut sta, &g(pn)), "{pn}");
        }
        assert!(takes(&mut sta, &g(68)));
        assert!(!takes(&mut sta, &g(68)));
    }

    /// A group frame under any key and id, the way the access point sends it during a change.
    fn group_at(key: u8, id: u8, pn: u64) -> Vec<u8> {
        let mut h = [0u8; 24];
        h[..2].copy_from_slice(&[8, 0x42]);
        h[4..10].copy_from_slice(&ALL);
        h[10..16].copy_from_slice(&AP);
        let mut f = vec![0u8; 128];
        let n = ccmp_encap(&h, &[key; 16], pn, id, b"once", &mut f);
        f.truncate(n);
        f
    }

    /// Both keys of a change count for themselves, and neither starts over while it is held.
    #[test]
    fn a_frame_is_good_once_in_either_slot() {
        let (mut sta, _) = Peer::joined(); // 0x44 under id 1
        assert!(takes(&mut sta, &group_at(0x44, 1, 500)));
        sta.sup.set_gtk(2, &[0x55; 16], &[7, 0, 0, 0, 0, 0, 0, 0]);
        assert!(!takes(&mut sta, &group_at(0x44, 1, 500)), "the older key, again");
        assert!(takes(&mut sta, &group_at(0x44, 1, 501)));
        assert!(!takes(&mut sta, &group_at(0x55, 2, 7)));
        assert!(takes(&mut sta, &group_at(0x55, 2, 8)));
        for _ in 0..2 {
            sta.sup.set_gtk(1, &[0x44; 16], &[0; 8]); // the older key is made the newest again
            for (key, id, pn) in [(0x44, 1, 501), (0x44, 1, 500), (0x55, 2, 8)] {
                assert!(!takes(&mut sta, &group_at(key, id, pn)), "{key:x} {pn}");
            }
        }
        assert!(takes(&mut sta, &group_at(0x44, 1, 502)));
        assert!(takes(&mut sta, &group_at(0x55, 2, 9)));
    }

    /// One key held under two ids is one key.
    #[test]
    fn a_key_under_another_id_is_the_same_key() {
        let (mut sta, _) = Peer::joined();
        assert!(takes(&mut sta, &group_at(0x44, 1, 5)));
        sta.sup.set_gtk(2, &[0x44; 16], &[0; 8]);
        for id in 0..4 {
            assert!(!takes(&mut sta, &group_at(0x44, id, 5)), "{id}");
        }
        assert!(takes(&mut sta, &group_at(0x44, 2, 6)));
        assert!(!takes(&mut sta, &group_at(0x44, 1, 6)));
    }

    /// The new key's numbers start where the access point says, below or above the old key's.
    /// A repeated message with the same key starts nothing over.
    #[test]
    fn a_new_group_key_starts_its_own_count() {
        let (mut sta, p) = Peer::joined();
        assert!(takes(&mut sta, &from_ap(&[0x44; 16], ALL, None, 5000)));
        sta.on_eapol(&p.group_from(3, 0x55, 7));
        let g = |pn| from_ap(&[0x55; 16], ALL, None, pn);
        assert!(!takes(&mut sta, &g(7)), "sent before the lamp got the key");
        assert!(takes(&mut sta, &g(8)));
        sta.on_eapol(&p.group_from(4, 0x55, 0));
        assert!(!takes(&mut sta, &g(8)), "same key again");
        assert!(takes(&mut sta, &g(9)));
    }

    /// Whatever the counters say, a fresh join takes the first frame under its new keys.
    #[test]
    fn a_rejoin_starts_over() {
        let (mut sta, p) = Peer::joined();
        assert!(takes(&mut sta, &from_ap(&p.ptk.tk, STA, None, 0xffff_ffff_ffff)));
        assert!(takes(&mut sta, &from_ap(&[0x44; 16], ALL, None, 0xffff_ffff_ffff)));
        let (mut sta, p) = Peer::joined();
        assert!(takes(&mut sta, &from_ap(&p.ptk.tk, STA, None, 1)));
        assert!(takes(&mut sta, &from_ap(&[0x44; 16], ALL, None, 1)));
    }

    /// Against a plain list of what was seen: random order, never a frame twice, and nothing
    /// refused that is new and at most 32 behind.
    #[test]
    fn the_group_window_agrees_with_a_list() {
        let mut r = 1u64;
        let (mut w, mut seen, mut high) = (crate::rxpn::GroupPn::NEW, std::collections::HashSet::new(), 0u64);
        for _ in 0..200_000 {
            r = r.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            let pn = (high + (r >> 33) % 48).saturating_sub(36).max(1);
            let f = from_hdr(pn);
            let want = pn > high || (high - pn <= 32 && !seen.contains(&pn));
            assert_eq!(w.fresh(&f), want, "{pn} after {high}");
            if want {
                w.note(&f);
                seen.insert(pn);
                high = high.max(pn);
            }
        }
        assert!(high > 1000);
    }
    /// DHCP on a group frame: `op` 1 = our request relayed back, 2 = the answer.
    fn dhcp(op: u8, xid: u32, mac: Mac, pn: u64) -> Vec<u8> {
        let mut p = vec![0u8; 8 + 20 + 8 + 240 + 1];
        p[..8].copy_from_slice(&[0xaa, 0xaa, 3, 0, 0, 0, 8, 0]);
        p[8] = 0x45;
        p[8 + 9] = 17;
        p[28..32].copy_from_slice(if op == 1 { &[0, 68, 0, 67] } else { &[0, 67, 0, 68] });
        p[36] = op;
        p[40..44].copy_from_slice(&xid.to_be_bytes());
        p[64..70].copy_from_slice(&mac);
        p[36 + 236..36 + 240].copy_from_slice(&[0x63, 0x82, 0x53, 0x63]);
        let mut h = [0u8; 24];
        h[..2].copy_from_slice(&[8, 0x42]);
        h[4..10].fill(0xff);
        h[10..16].copy_from_slice(&AP);
        let mut f = vec![0u8; 400];
        let n = ccmp_encap(&h, &[0x44; 16], pn, 1, &p, &mut f);
        f.truncate(n);
        f
    }
    fn hears(sta: &mut Sta, f: &[u8]) -> bool {
        sta.decrypt_data(f, &mut [0u8; 512]).is_some()
    }
    /// Joined to an access point whose real count is `real` and that says `rsc`.
    fn joined_with(rsc: [u8; 8]) -> Sta {
        let p = Peer::new(9);
        let mut m3 = p.m3(9, 2);
        m3[4 + 61..4 + 69].copy_from_slice(&rsc);
        m3[4 + 77..4 + 93].fill(0);
        let mut mic = [0u8; 20];
        hmac_sha1(&p.ptk.kck, &[&m3[..]], &mut mic);
        m3[4 + 77..4 + 93].copy_from_slice(&mic[..16]);
        let mut sta = Sta::from_pmk([7; 32], AP, STA, [3; 32]);
        sta.on_eapol(&Peer::m1(9, 1));
        assert_eq!(sta.on_eapol(&m3), Out::Connected);
        sta
    }
    fn le(n: u64) -> [u8; 8] {
        n.to_le_bytes()
    }
    fn be6(n: u64) -> [u8; 8] {
        let b = n.to_be_bytes();
        [b[2], b[3], b[4], b[5], b[6], b[7], 0, 0]
    }

    /// The access point's start value is right, 0, too high, or has its bytes swapped (six or
    /// eight of them): the broadcast answer arrives each time, on this join and the next, and
    /// so does the ARP request after it. What was sent before the answer stays refused.
    #[test]
    fn a_wrong_start_value_does_not_keep_the_lamp_from_an_address() {
        for real in [1u64, 200, 256, 300, 65536, 70_000] {
            for rsc in [le(real), le(0), le(real + 1), le(real + 100), le(real + 1_000_000), le(0xffff_ffff_ffff), le(u64::MAX), be6(real), real.to_be_bytes()] {
                for join in 0..2u32 {
                    let mut sta = joined_with(rsc);
                    sta.dhcp_ask(0xabc0 + join);
                    assert!(hears(&mut sta, &dhcp(2, 0xabc0 + join, STA, real + 1)), "{real} {rsc:x?}");
                    assert!(!hears(&mut sta, &dhcp(2, 0xabc0 + join, STA, real + 1)), "twice");
                    sta.dhcp_ask(0);
                    assert!(takes(&mut sta, &from_ap(&[0x44; 16], ALL, None, real + 2)), "ARP: {real} {rsc:x?}");
                    // Refused as far as the access point's own start value goes.
                    if (real..1 << 40).contains(&u64::from_le_bytes(rsc)) {
                        assert!(!takes(&mut sta, &from_ap(&[0x44; 16], ALL, None, real)), "older: {real} {rsc:x?}");
                    }
                    assert_eq!(sta.group_refused(), 0);
                }
            }
        }
    }

    /// The answer came straight to the lamp: its own request, relayed to everyone, does it.
    #[test]
    fn the_request_relayed_back_corrects_the_count_too() {
        let mut sta = joined_with(le(1_000_000));
        sta.dhcp_ask(7);
        assert!(hears(&mut sta, &dhcp(1, 7, STA, 50)));
        assert!(takes(&mut sta, &from_ap(&[0x44; 16], ALL, None, 51)));
    }

    #[test]
    fn an_old_answer_or_another_lamps_corrects_nothing() {
        let mut sta = joined_with(le(1000));
        sta.dhcp_ask(8);
        let other: Mac = [0xb0, 0xb1, 0xb2, 0xb3, 0xb4, 0xb6];
        assert!(!hears(&mut sta, &dhcp(2, 7, STA, 900)), "an earlier request");
        assert!(!hears(&mut sta, &dhcp(2, 8, other, 901)), "another lamp");
        assert!(!takes(&mut sta, &from_ap(&[0x44; 16], ALL, None, 902)), "not DHCP");
        assert_eq!(sta.group_refused(), 3);
        sta.dhcp_ask(0);
        assert!(!hears(&mut sta, &dhcp(2, 0, STA, 903)), "no request open");
        // One good frame, and the start value has proven itself: no exception any more.
        assert!(takes(&mut sta, &from_ap(&[0x44; 16], ALL, None, 1001)));
        sta.dhcp_ask(8);
        assert!(!hears(&mut sta, &dhcp(2, 8, STA, 904)));
        assert_eq!(sta.group_refused(), 0);
    }

    /// Never past the end of a short or odd frame.
    #[test]
    fn a_payload_of_any_length_is_read_within_its_end() {
        let sta = joined_with(le(9));
        let mut o = [0u8; 512];
        let mut s2 = joined_with(le(0));
        let n = s2.decrypt_data(&dhcp(2, 8, STA, 5), &mut o).unwrap();
        assert!(crate::rxpn::about_our_request(&o[..n], 8, &STA));
        for len in 0..n - 1 {
            assert!(!crate::rxpn::about_our_request(&o[..len], 8, &STA));
        }
        for ihl in 0..16 {
            o[8] = 0x40 | ihl;
            crate::rxpn::about_our_request(&o[..n], 8, &STA);
        }
        assert_eq!(sta.group_refused(), 0);
    }

    /// Just the headers: what the counters read.
    fn from_hdr(pn: u64) -> [u8; 32] {
        let (mut f, p) = ([0u8; 32], pn.to_le_bytes());
        f[0] = 8;
        f[24..26].copy_from_slice(&p[..2]);
        f[28..32].copy_from_slice(&p[2..6]);
        f
    }

    /// The messages come in
    /// their order.
    #[test]
    fn message_3_comes_after_message_1() {
        let mut kde = [0u8; 24];
        kde[..8].copy_from_slice(&[0xdd, 22, 0, 0x0f, 0xac, 1, 1, 0]);
        let mut wrapped = [0u8; 32];
        let n = crate::ccmp::aes_wrap(&[0; 16], &kde, &mut wrapped);
        let m3 = |kck: &[u8; 16]| {
            let mut m: Buf<256> = Buf::new();
            crate::wpa::build_eapol_key(0x13ca, &[9; 32], &[0, 0, 0, 0, 0, 0, 0, 1], &wrapped[..n], Some(kck), &mut m).unwrap();
            m.as_slice().to_vec()
        };
        let mut sta = Sta::from_pmk([7; 32], [1; 6], [2; 6], [3; 32]);
        assert_eq!(sta.on_eapol(&m3(&[5; 16])), Out::None); // a wrong MIC first changes nothing
        assert_eq!(sta.on_eapol(&m3(&[0; 16])), Out::None);
        assert_ne!(sta.phase(), Phase::Connected);
    }

    #[test]
    fn full_wpa2_sta_connect_then_data() {
        let mut sta = Sta::new(b"testnet", b"password12", AP, STA, [0xc0; 32]);
        let mut out: Buf<256> = Buf::new();
        // auth -> assoc -> associated
        assert!(matches!(sta.connect(&mut out), Out::Send(_)));
        assert_eq!(sta.phase(), Phase::Authenticating);
        sta.on_mgmt(subtype::AUTH, AP, 0, &mut out);
        assert_eq!(sta.phase(), Phase::Associating);
        sta.on_mgmt(subtype::ASSOC_RESP, AP, 0, &mut out);
        assert_eq!(sta.phase(), Phase::FourWay);

        // 4-way: M1 -> M2, M3 -> M4 + Connected.
        let anonce = [0xe0u8; 32];
        let m1 = eapol(0x0080 /*ACK*/, &anonce, None);
        assert!(matches!(sta.on_eapol(&m1), Out::Send(_)));
        // craft M3 with a MIC valid under the derived KCK.
        let kck = sta.sup.ptk().kck;
        let mut m3 = eapol(0x0140 /*MIC|INSTALL*/, &anonce, None);
        let mut mic = [0u8; 20];
        hmac_sha1(&kck, &[&m3[..]], &mut mic);
        m3[4 + 77..4 + 93].copy_from_slice(&mic[..16]);
        assert_eq!(sta.on_eapol(&m3), Out::Connected);
        assert_eq!(sta.phase(), Phase::Connected);

        // data plane: encrypt then decrypt round-trips under the installed TK.
        let mut hdr = [0u8; 24];
        hdr[0] = 0x08;
        hdr[10..16].copy_from_slice(&STA);
        let payload = b"hello over CCMP";
        let mut enc = [0u8; 128];
        let n = sta.encrypt_data(&hdr, payload, &mut enc);
        assert!(n > 24 + 8);
        let mut dec = [0u8; 128];
        let plen = sta.decrypt_data(&enc[..n], &mut dec).unwrap();
        assert_eq!(&dec[..plen], &payload[..]);
    }

    /// An AP that changes its group key installs the new one under the other key id and may
    /// keep sending under the old one for a while (or switch before we have the new one):
    /// group frames under both ids decrypt until the next change replaces the older one.
    #[test]
    fn group_frames_decrypt_under_old_and_new_key_during_a_group_key_change() {
        let mut sta = Sta::new(b"testnet", b"password12", AP, STA, [0xc0; 32]);
        sta.have_keys = true;
        let mut pn = 0;
        let mut group = |key: &[u8; 16], id: u8| {
            pn += 1;
            let mut hdr = [0u8; 24];
            hdr[0] = 0x08;
            hdr[1] = 0x02; // FromDS
            hdr[4..10].copy_from_slice(&[0x01, 0x00, 0x5e, 0x00, 0x00, 0xfb]); // multicast
            hdr[10..16].copy_from_slice(&AP);
            let mut f = [0u8; 128];
            let n = crate::ccmp::ccmp_encap(&hdr, key, pn, id, b"mdns query", &mut f);
            (f, n)
        };
        let mut ok = |sta: &mut Sta, key: &[u8; 16], id: u8| {
            let (f, n) = group(key, id);
            let mut out = [0u8; 128];
            sta.decrypt_data(&f[..n], &mut out).map(|l| &out[..l] == b"mdns query") == Some(true)
        };
        let (k1, k2, k3) = ([0x11u8; 16], [0x22u8; 16], [0x33u8; 16]);
        sta.sup.set_gtk(1, &k1, &[0; 8]); // message 3
        assert!(ok(&mut sta, &k1, 1));
        // The AP changes its key: the new one under id 2, the old one still in use.
        sta.sup.set_gtk(2, &k2, &[0; 8]);
        assert!(ok(&mut sta, &k1, 1), "the old key, during the change");
        assert!(ok(&mut sta, &k2, 2), "the new key");
        // The next change, under id 1 again: it replaces the oldest.
        sta.sup.set_gtk(1, &k3, &[0; 8]);
        assert!(!ok(&mut sta, &k1, 1));
        assert!(ok(&mut sta, &k3, 1));
        assert!(ok(&mut sta, &k2, 2));
        // The same key again (a repeated handshake) moves nothing.
        sta.sup.set_gtk(1, &k3, &[0; 8]);
        assert!(ok(&mut sta, &k2, 2) && ok(&mut sta, &k3, 1));
        // An AP that reuses the same id for a new key: the new key replaces it.
        sta.sup.set_gtk(1, &k1, &[0; 8]);
        assert!(ok(&mut sta, &k1, 1) && !ok(&mut sta, &k3, 1));
        assert!(ok(&mut sta, &k2, 2));
        // A key id we hold no key for: dropped, nothing else changes.
        assert!(!ok(&mut sta, &k2, 3));
        // A key shorter than 16 bytes is refused.
        sta.sup.set_gtk(3, &[0x44u8; 8], &[0; 8]);
        assert!(ok(&mut sta, &k1, 1) && ok(&mut sta, &k2, 2));
        assert_eq!(sta.sup.group_slot(3), None);
    }

    /// KRACK (CVE-2017-13077): a replayed message 3 must not install the key again, which
    /// would start the packet number over and reuse CCMP nonces.
    #[test]
    fn a_replayed_m3_neither_resets_the_nonce_nor_reinstalls_the_key() {
        let mut sta = Sta::new(b"testnet", b"password12", AP, STA, [0xc0; 32]);
        let m1 = eapol(0x008a, &[0xe0u8; 32], None);
        assert!(matches!(sta.on_eapol(&m1), Out::Send(_)));
        let kck = sta.sup.ptk().kck;
        let m3 = |replay: u8| {
            let mut f = eapol(0x03ca /*pairwise|INSTALL|ACK|MIC|SECURE*/, &[0xe0u8; 32], None);
            f[4 + 12] = replay;
            let mut mic = [0u8; 20];
            hmac_sha1(&kck, &[&f[..]], &mut mic);
            f[4 + 77..4 + 93].copy_from_slice(&mic[..16]);
            f
        };
        assert_eq!(sta.on_eapol(&m3(2)), Out::Connected);
        let tk = sta.tk();
        let mut hdr = [0u8; 24];
        hdr[0] = 0x08;
        hdr[10..16].copy_from_slice(&STA);
        // The CCMP header after the 24-byte MAC header: PN0 PN1 rsvd key-id PN2..PN5.
        let pn = |sta: &mut Sta| {
            let mut f = [0u8; 128];
            assert!(sta.encrypt_data(&hdr, b"data", &mut f) > 0);
            u64::from_le_bytes([f[24], f[25], f[28], f[29], f[30], f[31], 0, 0])
        };
        let mut last = pn(&mut sta);
        // The AP's own repeat, the same frame replayed, an older one, a newer one, and an
        // attacker's flood of each: the packet number only ever goes up, under one key.
        for replay in [3u8, 3, 2, 4, 4, 1, 5] {
            sta.on_m3_again(&m3(replay));
            assert_eq!(sta.tk(), tk);
            for _ in 0..3 {
                let next = pn(&mut sta);
                assert_eq!(next, last + 1, "packet number after message 3 #{replay}");
                last = next;
            }
        }
        // A replay of a counter already answered gets no reply either.
        assert_eq!(sta.on_m3_again(&m3(5)), 0);
        assert!(sta.on_m3_again(&m3(6)) > 0);
    }
}
