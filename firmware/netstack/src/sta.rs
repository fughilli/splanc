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

    /// CCMP-verify + decrypt an inbound protected data frame into `out`.
    ///
    /// Group-addressed frames (multicast/broadcast — addr1's I/G bit set, e.g. a
    /// broadcast DHCP OFFER, ARP, or IPv4/IPv6 multicast) are encrypted with the GTK,
    /// NOT the pairwise key. Decrypting them with the PTK fails the MIC, so they were
    /// silently dropped — invisible on an AP that unicasts the DHCP reply (the rig's
    /// dnsmasq), but fatal on one that broadcasts it. Select the key by frame type.
    pub fn decrypt_data(&self, frame: &[u8], out: &mut [u8]) -> Option<usize> {
        if !self.have_keys {
            return None;
        }
        // 802.11 addr1 (the receiver address) starts at byte 4; its LSB is the I/G bit.
        let group = frame.len() > 4 && frame[4] & 0x01 != 0;
        if group {
            // The key the AP sent it under: during a group key change both the old and the
            // new id are in use. An id we hold no key for is dropped (the link stays up).
            let gk = *self.sup.group_key(crate::ccmp::ccmp_key_id(frame)?)?;
            return ccmp_decap(frame, &gk, out).map(|(n, _pn)| n);
        }
        let tk = self.sup.ptk().tk;
        ccmp_decap(frame, &tk, out).map(|(n, _pn)| n)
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
        let group = |key: &[u8; 16], id: u8| {
            let mut hdr = [0u8; 24];
            hdr[0] = 0x08;
            hdr[1] = 0x02; // FromDS
            hdr[4..10].copy_from_slice(&[0x01, 0x00, 0x5e, 0x00, 0x00, 0xfb]); // multicast
            hdr[10..16].copy_from_slice(&AP);
            let mut f = [0u8; 128];
            let n = crate::ccmp::ccmp_encap(&hdr, key, 1, id, b"mdns query", &mut f);
            (f, n)
        };
        let ok = |sta: &Sta, key: &[u8; 16], id: u8| {
            let (f, n) = group(key, id);
            let mut out = [0u8; 128];
            sta.decrypt_data(&f[..n], &mut out).map(|l| &out[..l] == b"mdns query") == Some(true)
        };
        let (k1, k2, k3) = ([0x11u8; 16], [0x22u8; 16], [0x33u8; 16]);
        sta.sup.set_gtk(1, &k1); // message 3
        assert!(ok(&sta, &k1, 1));
        // The AP changes its key: the new one under id 2, the old one still in use.
        sta.sup.set_gtk(2, &k2);
        assert!(ok(&sta, &k1, 1), "the old key, during the change");
        assert!(ok(&sta, &k2, 2), "the new key");
        // The next change, under id 1 again: it replaces the oldest.
        sta.sup.set_gtk(1, &k3);
        assert!(!ok(&sta, &k1, 1));
        assert!(ok(&sta, &k3, 1));
        assert!(ok(&sta, &k2, 2));
        // The same key again (a repeated handshake) moves nothing.
        sta.sup.set_gtk(1, &k3);
        assert!(ok(&sta, &k2, 2) && ok(&sta, &k3, 1));
        // An AP that reuses the same id for a new key: the new key replaces it.
        sta.sup.set_gtk(1, &k1);
        assert!(ok(&sta, &k1, 1) && !ok(&sta, &k3, 1));
        assert!(ok(&sta, &k2, 2));
        // A key id we hold no key for: dropped, nothing else changes.
        assert!(!ok(&sta, &k2, 3));
        // A key shorter than 16 bytes is refused.
        sta.sup.set_gtk(3, &[0x44u8; 8]);
        assert!(ok(&sta, &k1, 1) && ok(&sta, &k2, 2));
        assert_eq!(sta.sup.group_key(3), None);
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
