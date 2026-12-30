//! The link after SAE against an AP written here from the standard, and against forgeries.

use super::*;
use crate::rsn::{sta_elements, STA_ELEMENTS_MAX};
use crate::soft::Soft;
use ledmapper_netstack::ccmp::ccmp_encap;

pub(crate) const AP: Mac = [2, 0, 0, 0, 0, 1];
pub(crate) const STA: Mac = [2, 0, 0, 0, 0, 2];
const PMK: [u8; 32] = [7; 32];
/// RSN: CCMP, SAE, management frame protection required; RSNX: hash-to-element.
pub(crate) const RSN: [u8; 28] = [48, 26, 1, 0, 0, 0x0f, 0xac, 4, 1, 0, 0, 0x0f, 0xac, 4, 1, 0, 0, 0x0f, 0xac, 8, 0xcc, 0, 0, 0, 0, 0x0f, 0xac, 6];
pub(crate) const RSNX: [u8; 3] = [244, 1, 0x20];

fn hex(s: &str) -> Vec<u8> {
    (0..s.len() / 2).map(|i| u8::from_str_radix(&s[2 * i..2 * i + 2], 16).unwrap()).collect()
}

/// RFC 4493, section 4.
#[test]
fn cmac_vectors() {
    let k: [u8; 16] = hex("2b7e151628aed2a6abf7158809cf4f3c").try_into().unwrap();
    let m = hex("6bc1bee22e409f96e93d7e117393172aae2d8a571e03ac9c9eb76fac45af8e5130c81c46a35ce411e5fbc1191a0a52eff69f2445df4f9b17ad2b417be66c3710");
    for (n, want) in [
        (0, "bb1d6929e95937287fa37d129b756746"),
        (16, "070a16b46b4d4144f79bdd9dd04a287c"),
        (40, "dfa66747de9ae63030ca32611497c827"),
        (64, "51f0bebf7e3b9d92fc49741779363cfe"),
    ] {
        assert_eq!(cmac(&k, &[&m[..n]]).to_vec(), hex(want), "{n} bytes");
        assert_eq!(cmac(&k, &[&m[..n / 3], &[], &m[n / 3..n]]).to_vec(), hex(want), "{n} bytes in parts");
    }
}

/// The AP's side.
pub(crate) struct Ap {
    pub(crate) pmk: [u8; 32],
    ptk: [u8; 48],
    anonce: [u8; 32],
    replay: u64,
    pn: u64,
    gtk: [u8; 16],
    igtk: [u8; 16],
    ipn: u64,
    /// The group key's packet number, as the key frames give it.
    rsc: u64,
}

impl Ap {
    pub(crate) fn new() -> Ap {
        Ap { pmk: PMK, ptk: [0; 48], anonce: [0xa5; 32], replay: 0, pn: 0, gtk: [0x61; 16], igtk: [0x16; 16], ipn: 0, rsc: 0 }
    }
    fn k(&self, i: usize) -> [u8; 16] {
        self.ptk[16 * i..16 * i + 16].try_into().unwrap()
    }
    fn frame(&mut self, info: u16, nonce: [u8; 32], data: &[u8]) -> Vec<u8> {
        self.replay += 1;
        let mut f = vec![2, 3];
        f.extend(((95 + data.len()) as u16).to_be_bytes());
        f.push(2);
        f.extend(info.to_be_bytes());
        f.extend([0, 16]);
        f.extend(self.replay.to_be_bytes());
        f.extend(nonce);
        f.extend([0; 16]);
        f.extend(self.rsc.to_le_bytes());
        f.extend([0; 24]);
        f.extend((data.len() as u16).to_be_bytes());
        f.extend(data);
        if info & MIC != 0 {
            let m = cmac(&self.k(0), &[&f]);
            f[81..97].copy_from_slice(&m);
        }
        f
    }
    pub(crate) fn m1(&mut self) -> Vec<u8> {
        let n = self.anonce;
        self.frame(PAIRWISE | ACK, n, &[])
    }
    /// Message 2: derive, check its code and what it says the station asked for.
    pub(crate) fn on_m2(&mut self, f: &[u8], asked: &[u8]) {
        let snonce: [u8; 32] = f[17..49].try_into().unwrap();
        let mut c = [AP, STA].concat();
        let (lo, hi) = if self.anonce < snonce { (self.anonce, snonce) } else { (snonce, self.anonce) };
        c.extend([lo, hi].concat());
        kdf::<Soft>(&self.pmk, b"Pairwise key expansion", &c, &mut self.ptk);
        self.check(f);
        assert_eq!(&f[99..], asked);
    }
    pub(crate) fn check(&self, f: &[u8]) {
        let mut z = f.to_vec();
        z[81..97].fill(0);
        assert_eq!(cmac(&self.k(0), &[&z])[..], f[81..97], "the reply's code");
        assert_eq!(f[9..17], self.replay.to_be_bytes(), "the reply's counter");
    }
    fn wrap(&self, plain: &[u8]) -> Vec<u8> {
        let mut p = plain.to_vec();
        if p.len() % 8 != 0 || p.len() < 16 {
            p.push(0xdd);
        }
        while p.len() % 8 != 0 || p.len() < 16 {
            p.push(0);
        }
        // RFC 3394, 2.2.1. The netstack's own stops at 64 bytes, too few for these.
        let (aes, n) = (Aes128::new(&self.k(1)), p.len() / 8);
        let mut a = [0xa6; 8];
        for t in 1..=6 * n {
            let r = &mut p[(t - 1) % n * 8..][..8];
            let mut b: [u8; 16] = [&a[..], r].concat().try_into().unwrap();
            aes.encrypt_block(&mut b);
            a = (u64::from_be_bytes(b[..8].try_into().unwrap()) ^ t as u64).to_be_bytes();
            r.copy_from_slice(&b[8..]);
        }
        [&a[..], &p].concat()
    }
    fn keys(&self, igtk: bool) -> Vec<u8> {
        let mut k = vec![0xdd, 22, 0, 0x0f, 0xac, 1, 1, 0];
        k.extend(self.gtk);
        if igtk {
            k.extend([0xdd, 28, 0, 0x0f, 0xac, 9, 4, 0]);
            k.extend(&self.ipn.to_le_bytes()[..6]);
            k.extend(self.igtk);
        }
        k
    }
    pub(crate) fn m3(&mut self, elements: &[u8], igtk: bool) -> Vec<u8> {
        let d = self.wrap(&[elements, &self.keys(igtk)].concat());
        let n = self.anonce;
        self.frame(PAIRWISE | ACK | MIC | SECURE | INSTALL | ENCRYPTED, n, &d)
    }
    fn group(&mut self) -> Vec<u8> {
        let d = self.wrap(&self.keys(true));
        self.frame(ACK | MIC | SECURE | ENCRYPTED, [0; 32], &d)
    }
    pub(crate) fn mgmt(&mut self, fc0: u8, body: &[u8]) -> Vec<u8> {
        self.pn += 1;
        let mut f = vec![fc0, 0x40, 0, 0];
        f.extend([STA, AP, AP].concat());
        f.extend([0x30, 0x12]);
        let p = self.pn.to_le_bytes();
        f.extend([p[0], p[1], 0, 0x20, p[2], p[3], p[4], p[5]]);
        f.extend(body);
        f.extend([0; 8]);
        let (n, a) = mgmt_nonce_aad(&f, self.pn);
        ccm_seal::<8>(&self.k(2), &n, &a, &mut f[32..], body.len());
        f
    }
    fn group_mgmt(&mut self, fc0: u8, body: &[u8]) -> Vec<u8> {
        self.ipn += 1;
        let mut f = vec![fc0, 0, 0, 0];
        f.extend([[0xff; 6], AP, AP].concat());
        f.extend([0x40, 0x12]);
        f.extend(body);
        f.extend([76, 16, 4, 0]);
        f.extend(&self.ipn.to_le_bytes()[..6]);
        let m = cmac(&self.igtk, &[&[fc0, 0], &f[4..22], &f[24..], &[0; 8]]);
        f.extend(&m[..8]);
        f
    }
    /// What the station sent, opened: its body.
    fn open(&self, f: &[u8]) -> Vec<u8> {
        assert_eq!(f[1], 0x40, "protected");
        assert_eq!((&f[4..10], &f[10..16]), (&AP[..], &STA[..]));
        let pn = u64::from(u16::from_le_bytes([f[24], f[25]])) | u64::from(u32::from_le_bytes(f[28..32].try_into().unwrap())) << 16;
        let (n, a) = mgmt_nonce_aad(f, pn);
        let mut b = f[32..].to_vec();
        let l = b.len();
        let n = ccm_open::<8>(&self.k(2), &n, &a, &mut b, l).expect("sealed with the pairwise key");
        b.truncate(n);
        b
    }
}

fn link(beacon: &[u8]) -> (Link, Vec<u8>) {
    let mut e = [0; STA_ELEMENTS_MAX];
    let n = sta_elements(true, true, &mut e);
    (Link::new(&PMK, AP, STA, [0x33; 32], &e[..n], elements_digest::<Soft>(beacon), true), e[..n].to_vec())
}

fn beacon() -> Vec<u8> {
    [&[0, 1, b'x'][..], &RSN, &RSNX].concat()
}

fn send(s: Step) -> usize {
    match s {
        Step::Send(n) => n,
        s => panic!("{s:?}"),
    }
}

fn joined() -> (Link, Ap) {
    let (mut l, asked) = link(&beacon());
    let (mut ap, mut out) = (Ap::new(), [0; REPLY_MAX]);
    let n = send(l.on_eapol::<Soft>(&ap.m1(), &mut out));
    ap.on_m2(&out[..n], &asked);
    let m3 = ap.m3(&[&RSN[..], &RSNX].concat(), true);
    let Step::Up(n) = l.on_eapol::<Soft>(&[&m3[..], &[0; 4]].concat(), &mut out) else { panic!("not up") };
    ap.check(&out[..n]);
    assert!(l.is_up() && l.protects_mgmt());
    (l, ap)
}

fn data_hdr(group: bool) -> [u8; 24] {
    let mut h = [0; 24];
    h[..2].copy_from_slice(&[8, 0x42]);
    h[4..10].copy_from_slice(&if group { [0xff; 6] } else { STA });
    h[10..16].copy_from_slice(&AP);
    h
}

#[test]
fn joins_and_carries_data() {
    let (mut l, ap) = joined();
    let (mut f, mut o) = ([0; 128], [0; 128]);
    let n = ccmp_encap(&data_hdr(false), &ap.k(2), 1, 0, b"hello", &mut f);
    assert_eq!(l.open_data(&f[..n], &mut o).map(|n| o[..n].to_vec()), Some(b"hello".to_vec()));
    let n = ccmp_encap(&data_hdr(true), &ap.gtk, 1, 1, b"all", &mut f);
    assert_eq!(l.open_data(&f[..n], &mut o).map(|n| o[..n].to_vec()), Some(b"all".to_vec()));
}

#[test]
fn takes_every_data_frame_once_in_any_order() {
    let (mut l, mut ap) = joined();
    let mut o = [0; 128];
    let frame = |k: &[u8; 16], group: bool, tid: Option<u8>, pn: u64| {
        let mut h = data_hdr(group).to_vec();
        if let Some(t) = tid {
            h[0] |= 0x80;
            h.extend([t, 0]);
        }
        let mut f = [0; 128];
        let n = ccmp_encap(&h, k, pn, group as u8, b"data", &mut f);
        f[..n].to_vec()
    };
    let tk = ap.k(2);
    for (pn, ok) in [(1, true), (1, false), (5, true), (3, true), (3, false), (5, false), (0, false), (100, true), (37, true), (36, false), (99, true), (99, false), (1 << 40, true), (100, false)] {
        assert_eq!(l.open_data(&frame(&tk, false, None, pn), &mut o).is_some(), ok, "number {pn}");
    }
    // Another class may lag far behind, but has its own once.
    assert!(l.open_data(&frame(&tk, false, Some(1), 7), &mut o).is_some());
    assert!(l.open_data(&frame(&tk, false, Some(1), 7), &mut o).is_none());
    // A forged frame with a high number uses nothing up.
    let mut bad = frame(&tk, false, Some(2), 1 << 47);
    *bad.last_mut().unwrap() ^= 1;
    assert!(l.open_data(&bad, &mut o).is_none());
    assert!(l.open_data(&frame(&tk, false, Some(2), 1), &mut o).is_some());
    // The group key: from the number the AP gave; the same key again starts nothing over.
    let mut eo = [0; REPLY_MAX];
    (ap.gtk, ap.rsc) = ([0x62; 16], 1000);
    send(l.on_eapol::<Soft>(&ap.group(), &mut eo));
    assert!(l.open_data(&frame(&ap.gtk, true, None, 1000), &mut o).is_none());
    assert!(l.open_data(&frame(&ap.gtk, true, None, 1001), &mut o).is_some());
    ap.rsc = 0;
    send(l.on_eapol::<Soft>(&ap.group(), &mut eo));
    assert!(l.open_data(&frame(&ap.gtk, true, None, 1001), &mut o).is_none());
}

/// Key frames with a good code and nonsense inside, as a broken AP would send them.
#[test]
fn signed_nonsense_does_no_harm() {
    let mut x = 0x0123_4567_89ab_cdefu64;
    let mut r = move |m: usize| {
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        (x >> 20) as usize % m
    };
    let rounds = std::env::var("N").ok().and_then(|n| n.parse().ok()).unwrap_or(200);
    let (mut out, mut ups) = ([0; REPLY_MAX], 0);
    let good = [&RSN[..], &RSNX].concat();
    for _ in 0..rounds {
        let (mut l, asked) = link(&beacon());
        let mut ap = Ap::new();
        let n = send(l.on_eapol::<Soft>(&ap.m1(), &mut out));
        ap.on_m2(&out[..n], &asked);
        let mut kd = [&good[..], &ap.keys(r(2) == 0)].concat();
        for _ in 0..r(4) {
            let at = r(kd.len());
            kd[at] = [0, 1, 0x7f, 0xff, r(256) as u8][r(5)];
        }
        if r(4) == 0 {
            kd.truncate(r(kd.len() + 1));
        }
        if r(8) == 0 {
            kd.resize(r(400), 0xdd);
        }
        let info = PAIRWISE | ACK | MIC | SECURE | INSTALL | ENCRYPTED;
        let data = if r(8) == 0 { kd.clone() } else { ap.wrap(&kd) };
        let n = ap.anonce;
        let f = ap.frame(if r(4) == 0 { info ^ 1 << r(16) } else { info }, n, &data);
        l.on_eapol::<Soft>(&f, &mut out);
        if l.is_up() {
            ups += 1;
            assert!(kd.starts_with(&good), "only with the beacon's own elements");
        }
    }
    assert!(ups > rounds / 20 && ups < rounds / 2, "{ups} of {rounds}");
}

#[test]
fn a_weakened_beacon_ends_the_join() {
    // The beacon seen said WPA2 only; the AP's own message 3 says WPA3.
    let mut weak = beacon();
    let at = weak.iter().rposition(|&b| b == 8).unwrap();
    weak[at] = 2;
    let (mut l, asked) = link(&weak);
    let (mut ap, mut out) = (Ap::new(), [0; REPLY_MAX]);
    let n = send(l.on_eapol::<Soft>(&ap.m1(), &mut out));
    ap.on_m2(&out[..n], &asked);
    let m3 = ap.m3(&[&RSN[..], &RSNX].concat(), true);
    assert_eq!(l.on_eapol::<Soft>(&m3, &mut out), Step::Downgraded);
    assert!(!l.is_up());
}

#[test]
fn a_frame_without_the_right_key_or_keys_is_ignored() {
    let (mut l, _) = link(&beacon());
    let (mut ap, mut out) = (Ap::new(), [0; REPLY_MAX]);
    send(l.on_eapol::<Soft>(&ap.m1(), &mut out));
    let f = ap.m3(&[&RSN[..], &RSNX].concat(), true); // under another key
    assert_eq!(l.on_eapol::<Soft>(&f, &mut out), Step::Ignored);
    assert!(!l.is_up());
    // Nor may the integrity key be missing where management frames are protected.
    let n = send(l.on_eapol::<Soft>(&ap.m1(), &mut out));
    let mut e = [0; STA_ELEMENTS_MAX];
    let en = sta_elements(true, true, &mut e);
    ap.on_m2(&out[..n], &e[..en]);
    let f = ap.m3(&[&RSN[..], &RSNX].concat(), false);
    assert_eq!(l.on_eapol::<Soft>(&f, &mut out), Step::Ignored);
}

#[test]
fn repeated_messages_reinstall_nothing() {
    let (mut l, mut ap) = joined();
    let mut out = [0; REPLY_MAX];
    let mut f = [0; 128];
    for _ in 0..5 {
        l.seal_data(&data_hdr(false), &mut f, 10);
    }
    let (pn, ptk) = (l.tx_pn, l.ptk);
    // Message 3 with a later counter (our message 4 was lost): answered, keys and numbers stay.
    let again = ap.m3(&[&RSN[..], &RSNX].concat(), true);
    let n = send(l.on_eapol::<Soft>(&again, &mut out));
    ap.check(&out[..n]);
    assert_eq!((l.tx_pn, l.ptk), (pn, ptk));
    // The same frame once more, and a message 1.
    assert_eq!(l.on_eapol::<Soft>(&again, &mut out), Step::Ignored);
    ap.anonce = [0x5a; 32];
    assert_eq!(l.on_eapol::<Soft>(&ap.m1(), &mut out), Step::Ignored);
    assert_eq!((l.tx_pn, l.ptk), (pn, ptk));
    // A group key change, then the old one again.
    let old = ap.group();
    send(l.on_eapol::<Soft>(&old, &mut out));
    ap.gtk = [0x62; 16];
    let new = ap.group();
    let n = send(l.on_eapol::<Soft>(&new, &mut out));
    ap.check(&out[..n]);
    assert_eq!(l.on_eapol::<Soft>(&old, &mut out), Step::Ignored);
    assert_eq!(l.gtk, [0x62; 16]);
}

#[test]
fn only_the_ap_can_say_goodbye() {
    let mut out = [0; MGMT_MAX];
    for fc in [DEAUTH, DISASSOC] {
        // Unprotected: a question to the AP, who answers; the link stays.
        let (mut l, mut ap) = joined();
        let mut forged = vec![fc, 0, 0, 0];
        forged.extend([STA, AP, AP].concat());
        forged.extend([0, 0, 7, 0]);
        let Act::Send(n) = l.on_mgmt(1000, &forged, &mut out) else { panic!("no question") };
        let q = ap.open(&out[..n]);
        assert_eq!((out[0], &q[..2]), (ACTION, &[SA_QUERY, 0][..]));
        assert_eq!(l.on_mgmt(1001, &forged, &mut out), Act::None, "one question at a time");
        let a = ap.mgmt(ACTION, &[SA_QUERY, 1, q[2], q[3]]);
        assert_eq!(l.on_mgmt(1050, &a, &mut out), Act::None);
        assert_eq!(l.tick(9000, &mut out), Act::None);
        assert!(l.is_up());
        // To everyone, without and with a wrong code.
        let mut all = forged.clone();
        all[4..10].fill(0xff);
        assert_eq!(l.on_mgmt(9000, &all, &mut out), Act::None);
        let good = ap.group_mgmt(fc, &[3, 0]);
        let mut bad = good.clone();
        *bad.last_mut().unwrap() ^= 1;
        assert_eq!(l.on_mgmt(9000, &bad, &mut out), Act::None);
        // The AP's own, with the padding the receiver may leave; and never twice.
        assert_eq!(l.on_mgmt(9000, &[&good[..], &[9, 9]].concat(), &mut out), Act::Drop(3));
        assert_eq!(l.on_mgmt(9000, &good, &mut out), Act::None);
        let one = ap.mgmt(fc, &[4, 0]);
        assert_eq!(l.on_mgmt(9000, &[&one[..], &[0; 4]].concat(), &mut out), Act::Drop(4));
        assert_eq!(l.on_mgmt(9000, &one, &mut out), Act::None);
    }
}

/// An AP that restarted doesn't know the station: its goodbye can't be protected.
#[test]
fn an_ap_that_forgot_us_is_left_within_a_second() {
    let (mut l, _) = joined();
    let mut out = [0; MGMT_MAX];
    let mut f = vec![DEAUTH, 0, 0, 0];
    f.extend([STA, AP, AP].concat());
    f.extend([0, 0, 6, 0]);
    let t0 = u32::MAX - 300; // across the clock's wrap
    assert!(matches!(l.on_mgmt(t0, &f, &mut out), Act::Send(_)));
    let mut asked = 1;
    for ms in 1..=QUERY_GIVE_UP_MS {
        match l.tick(t0.wrapping_add(ms), &mut out) {
            Act::Send(_) => asked += 1,
            Act::Drop(r) => {
                assert_eq!((r, ms, asked), (0, QUERY_GIVE_UP_MS, 5));
                return;
            }
            Act::None => {}
        }
    }
    panic!("still waiting");
}

#[test]
fn answers_the_aps_question_and_says_goodbye_protected() {
    let (mut l, mut ap) = joined();
    let mut out = [0; MGMT_MAX];
    let q = ap.mgmt(ACTION, &[SA_QUERY, 0, 0x12, 0x34]);
    let Act::Send(n) = l.on_mgmt(0, &q, &mut out) else { panic!("no answer") };
    assert_eq!(ap.open(&out[..n]), [SA_QUERY, 1, 0x12, 0x34]);
    let n = l.goodbye(3, &mut out);
    assert_eq!((out[0], ap.open(&out[..n])), (DEAUTH, vec![3, 0]));
}

/// Frames from the air, damaged and made up: no panic, and never a link or a goodbye.
#[test]
fn garbage_does_no_harm() {
    let mut x = 0x9e37_79b9_7f4a_7c15u64;
    let mut r = move |m: usize| {
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        (x >> 20) as usize % m
    };
    let rounds = std::env::var("N").ok().and_then(|n| n.parse().ok()).unwrap_or(1_000);
    let (mut eo, mut mo) = ([0; REPLY_MAX], [0; MGMT_MAX]);
    let (mut up, mut ap) = joined();
    let (mut new, _) = link(&beacon());
    let eapol = [ap.m1(), ap.m3(&[&RSN[..], &RSNX].concat(), true), ap.group()];
    let mgmt = [ap.mgmt(DEAUTH, &[1, 0]), ap.group_mgmt(DEAUTH, &[1, 0]), ap.mgmt(ACTION, &[SA_QUERY, 0, 1, 2])];
    let keys = (up.ptk, up.gtk);
    for i in 0..rounds {
        let mut e = eapol[r(3)].clone();
        let mut m = mgmt[r(3)].clone();
        for f in [&mut e, &mut m] {
            let at = r(f.len());
            f[at] ^= 1 << r(8);
            for _ in 0..r(3) {
                let at = r(f.len());
                f[at] = [0, 1, 0x7f, 0xff, r(256) as u8][r(5)];
            }
            if r(3) == 0 {
                f.truncate(r(f.len() + 1));
            }
        }
        // The new link shares the joined one's nonces, so the AP's own frames would bring it
        // up: only those, where the changes cancelled out.
        new.on_eapol::<Soft>(&e, &mut eo);
        if new.is_up() {
            assert!(e.starts_with(&eapol[1]), "{e:02x?}");
            new = link(&beacon()).0;
        }
        up.on_eapol::<Soft>(&e, &mut eo);
        assert_eq!((up.ptk, up.gtk), keys);
        // Fields no code covers (duration, sequence number, the retry bit) may differ.
        let same = |k: &Vec<u8>| m.len() >= k.len() && (0..k.len()).all(|j| m[j] == k[j] || matches!(j, 1..=3 | 22 | 23));
        if !mgmt.iter().any(same) {
            assert!(!matches!(up.on_mgmt(i, &m, &mut mo), Act::Drop(_)), "{m:02x?}");
        }
        let _ = up.open_data(&m, &mut [0; 64]);
        up.query = None;
    }
}
