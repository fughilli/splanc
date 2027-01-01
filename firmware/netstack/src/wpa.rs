//! WPA2-PSK (RSN) supplicant — the 802.11 4-way handshake and key hierarchy,
//! allocation-free. Replaces the vendor supplicant's role for STA association:
//! derive the PMK from the passphrase, run the 4-way handshake against the AP's
//! authenticator, and produce the pairwise (PTK) and group (GTK) keys the CCMP
//! layer installs.
//!
//! The crypto is self-contained and small (HMAC-SHA1 / PBKDF2 / the WPA PRF are
//! the only primitives the handshake itself needs), and validated against the
//! official FIPS-180 / RFC-2202 / RFC-6070 / 802.11i vectors in the tests. AES
//! (for the encrypted-GTK KDE in message 3) is provided by [`ccmp`](crate::ccmp)
//! via the [`KeyUnwrap`] hook, keeping this module free of a block cipher.

use crate::rxpn::{GroupPn, PairPn};
use crate::rx::{Buf, Overflow};

pub type Nonce = [u8; 32];

/// Pairwise Transient Key, split into its confirmation / encryption / temporal
/// parts (CCMP uses a 128-bit TK).
#[derive(Clone, Copy, Default)]
pub struct Ptk {
    pub kck: [u8; 16], // EAPOL-Key MIC key
    pub kek: [u8; 16], // EAPOL-Key encryption key (unwraps the GTK)
    pub tk: [u8; 16],  // CCMP temporal key
}

/// AES key unwrap (RFC 3394), used to decrypt the GTK KDE in message 3. Provided
/// by the caller (the `ccmp` AES) so this module carries no block cipher.
pub trait KeyUnwrap {
    /// Unwrap `wrapped` (n+1 64-bit blocks) with `kek` into `out`; returns the
    /// plaintext length, or `Err` on integrity failure.
    // A unit error is deliberate: an AES-unwrap integrity failure carries no
    // recoverable detail, and a bespoke error enum would add no information in
    // this no_std path.
    #[allow(clippy::result_unit_err)]
    fn aes_unwrap(&self, kek: &[u8; 16], wrapped: &[u8], out: &mut [u8]) -> Result<usize, ()>;
}

// --- SHA-1 (FIPS 180) --------------------------------------------------------

struct Sha1 {
    h: [u32; 5],
    len: u64,
    block: [u8; 64],
    n: usize,
}

impl Sha1 {
    fn new() -> Self {
        Sha1 { h: [0x67452301, 0xEFCDAB89, 0x98BADCFE, 0x10325476, 0xC3D2E1F0], len: 0, block: [0; 64], n: 0 }
    }
    fn update(&mut self, mut data: &[u8]) {
        self.len += data.len() as u64;
        while !data.is_empty() {
            let take = core::cmp::min(64 - self.n, data.len());
            self.block[self.n..self.n + take].copy_from_slice(&data[..take]);
            self.n += take;
            data = &data[take..];
            if self.n == 64 {
                self.process();
                self.n = 0;
            }
        }
    }
    fn process(&mut self) {
        let mut w = [0u32; 80];
        for (i, wi) in w.iter_mut().take(16).enumerate() {
            *wi = u32::from_be_bytes([self.block[i * 4], self.block[i * 4 + 1], self.block[i * 4 + 2], self.block[i * 4 + 3]]);
        }
        for i in 16..80 {
            w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1);
        }
        let (mut a, mut b, mut c, mut d, mut e) = (self.h[0], self.h[1], self.h[2], self.h[3], self.h[4]);
        for (i, &wi) in w.iter().enumerate() {
            let (f, k) = match i {
                0..=19 => ((b & c) | ((!b) & d), 0x5A827999u32),
                20..=39 => (b ^ c ^ d, 0x6ED9EBA1),
                40..=59 => ((b & c) | (b & d) | (c & d), 0x8F1BBCDC),
                _ => (b ^ c ^ d, 0xCA62C1D6),
            };
            let t = a.rotate_left(5).wrapping_add(f).wrapping_add(e).wrapping_add(k).wrapping_add(wi);
            e = d;
            d = c;
            c = b.rotate_left(30);
            b = a;
            a = t;
        }
        self.h[0] = self.h[0].wrapping_add(a);
        self.h[1] = self.h[1].wrapping_add(b);
        self.h[2] = self.h[2].wrapping_add(c);
        self.h[3] = self.h[3].wrapping_add(d);
        self.h[4] = self.h[4].wrapping_add(e);
    }
    fn finish(mut self) -> [u8; 20] {
        let bits = self.len * 8;
        self.update(&[0x80]);
        while self.n != 56 {
            self.update(&[0]);
        }
        self.update(&bits.to_be_bytes());
        let mut out = [0u8; 20];
        for i in 0..5 {
            out[i * 4..i * 4 + 4].copy_from_slice(&self.h[i].to_be_bytes());
        }
        out
    }
}

pub fn sha1(data: &[u8]) -> [u8; 20] {
    let mut h = Sha1::new();
    h.update(data);
    h.finish()
}

/// HMAC-SHA1 over up to two data chunks (avoids concatenation buffers).
pub fn hmac_sha1(key: &[u8], data: &[&[u8]], out: &mut [u8; 20]) {
    let mut k0 = [0u8; 64];
    if key.len() > 64 {
        k0[..20].copy_from_slice(&sha1(key));
    } else {
        k0[..key.len()].copy_from_slice(key);
    }
    let mut ipad = [0x36u8; 64];
    let mut opad = [0x5cu8; 64];
    for i in 0..64 {
        ipad[i] ^= k0[i];
        opad[i] ^= k0[i];
    }
    let mut inner = Sha1::new();
    inner.update(&ipad);
    for d in data {
        inner.update(d);
    }
    let ih = inner.finish();
    let mut outer = Sha1::new();
    outer.update(&opad);
    outer.update(&ih);
    *out = outer.finish();
}

/// PBKDF2-HMAC-SHA1 (RFC 2898) — WPA2 uses c=4096, dkLen=32 for the PMK.
pub fn pbkdf2_sha1(pass: &[u8], salt: &[u8], iters: u32, out: &mut [u8]) {
    let mut block = 1u32;
    let mut off = 0;
    while off < out.len() {
        let mut u = [0u8; 20];
        hmac_sha1(pass, &[salt, &block.to_be_bytes()], &mut u);
        let mut t = u;
        for _ in 1..iters {
            let mut next = [0u8; 20];
            hmac_sha1(pass, &[&u], &mut next);
            u = next;
            for i in 0..20 {
                t[i] ^= u[i];
            }
        }
        let take = core::cmp::min(20, out.len() - off);
        out[off..off + take].copy_from_slice(&t[..take]);
        off += take;
        block += 1;
    }
}

/// The WPA PRF (802.11i): expand `key` over `label || 0x00 || data || counter`
/// to `out.len()` bytes via HMAC-SHA1.
fn prf(key: &[u8], label: &[u8], data: &[u8], out: &mut [u8]) {
    let mut off = 0u8;
    let mut pos = 0;
    while pos < out.len() {
        let mut digest = [0u8; 20];
        hmac_sha1(key, &[label, &[0x00], data, &[off]], &mut digest);
        let take = core::cmp::min(20, out.len() - pos);
        out[pos..pos + take].copy_from_slice(&digest[..take]);
        pos += take;
        off += 1;
    }
}

/// PMK = PBKDF2(passphrase, ssid, 4096, 32).
pub fn pmk(passphrase: &[u8], ssid: &[u8]) -> [u8; 32] {
    let mut k = [0u8; 32];
    pbkdf2_sha1(passphrase, ssid, 4096, &mut k);
    k
}

/// Incremental PMK derivation. The PMK is PBKDF2-HMAC-SHA1 with c=4096 — ~8192 HMAC-SHA1s,
/// ~1.8s of pure compute on the C6. Done synchronously it FREEZES the single-core transport
/// loop for that whole time, starving the BLE link (its supervision timer expires and a
/// provisioner drops the link mid-join). This spreads the work across many `step()` calls so
/// the caller can service BLE/coex/RX between chunks; the result is bit-identical to `pmk()`.
pub struct PmkDeriv {
    pass: [u8; 64],
    pass_len: usize,
    salt: [u8; 32], // ssid
    salt_len: usize,
    out: [u8; 32],
    block: u32,  // 1-based PBKDF2 block index (dkLen 32 / 20 => 2 blocks)
    u: [u8; 20],  // current U_j
    t: [u8; 20],  // running XOR accumulator T for this block
    iter: u32,    // HMACs done in this block so far (1..=4096)
    off: usize,   // output bytes filled
    done: bool,
}

impl PmkDeriv {
    pub fn new(passphrase: &[u8], ssid: &[u8]) -> Self {
        let mut s = PmkDeriv {
            pass: [0; 64], pass_len: passphrase.len().min(64),
            salt: [0; 32], salt_len: ssid.len().min(32),
            out: [0; 32], block: 1, u: [0; 20], t: [0; 20], iter: 0, off: 0, done: false,
        };
        s.pass[..s.pass_len].copy_from_slice(&passphrase[..s.pass_len]);
        s.salt[..s.salt_len].copy_from_slice(&ssid[..s.salt_len]);
        s.start_block();
        s
    }

    // U1 = HMAC(pass, salt || INT(block)); T = U1; iter = 1.
    fn start_block(&mut self) {
        let mut u = [0u8; 20];
        hmac_sha1(&self.pass[..self.pass_len],
                  &[&self.salt[..self.salt_len], &self.block.to_be_bytes()], &mut u);
        self.u = u;
        self.t = u;
        self.iter = 1;
    }

    /// Perform up to `chunk` HMAC-SHA1 iterations. Returns true once the full 32-byte PMK is ready.
    pub fn step(&mut self, chunk: u32) -> bool {
        if self.done {
            return true;
        }
        let mut budget = chunk;
        while budget > 0 {
            if self.iter >= 4096 {
                // Block complete: fold T into the output, advance to the next block (or finish).
                let take = core::cmp::min(20, self.out.len() - self.off);
                self.out[self.off..self.off + take].copy_from_slice(&self.t[..take]);
                self.off += take;
                if self.off >= self.out.len() {
                    self.done = true;
                    return true;
                }
                self.block += 1;
                self.start_block(); // does U1 for the new block (one HMAC)
                budget -= 1;
                continue;
            }
            let mut next = [0u8; 20];
            hmac_sha1(&self.pass[..self.pass_len], &[&self.u], &mut next);
            self.u = next;
            for i in 0..20 {
                self.t[i] ^= self.u[i];
            }
            self.iter += 1;
            budget -= 1;
        }
        false
    }

    pub fn pmk(&self) -> [u8; 32] {
        self.out
    }
}

/// Derive the PTK from the PMK and the two nonces + MAC addresses (802.11i
/// "Pairwise key expansion"): data = min(AA,SA)||max(AA,SA)||min(N)||max(N).
pub fn derive_ptk(pmk: &[u8; 32], aa: &[u8; 6], sa: &[u8; 6], anonce: &Nonce, snonce: &Nonce) -> Ptk {
    let mut data = [0u8; 76];
    let (lo_mac, hi_mac) = if aa <= sa { (aa, sa) } else { (sa, aa) };
    data[0..6].copy_from_slice(lo_mac);
    data[6..12].copy_from_slice(hi_mac);
    let (lo_n, hi_n) = if anonce <= snonce { (anonce, snonce) } else { (snonce, anonce) };
    data[12..44].copy_from_slice(lo_n);
    data[44..76].copy_from_slice(hi_n);
    let mut out = [0u8; 48];
    prf(pmk, b"Pairwise key expansion", &data, &mut out);
    let mut ptk = Ptk::default();
    ptk.kck.copy_from_slice(&out[0..16]);
    ptk.kek.copy_from_slice(&out[16..32]);
    ptk.tk.copy_from_slice(&out[32..48]);
    ptk
}

// --- EAPOL-Key framing + 4-way state machine ---------------------------------

const EAPOL_HDR: usize = 4; // version, type, length[2]
pub const KEY_INFO_MIC: u16 = 0x0100;
pub const KEY_INFO_ACK: u16 = 0x0080;
pub const KEY_INFO_INSTALL: u16 = 0x0040;
pub const KEY_INFO_SECURE: u16 = 0x0200;
pub const KEY_INFO_KEY_TYPE: u16 = 0x0008; // 1 = pairwise key

/// The STA's RSN IE, echoed in EAPOL M2's key data (must match the association
/// request exactly or the authenticator rejects M2): WPA2-PSK, group CCMP, pairwise
/// CCMP, AKM PSK. The group cipher (00-0f-ac-04) MUST equal the one in the
/// Association Request (build_assoc in netstack_transport.cpp) and be one this
/// CCMP-only stack implements; it was 00-0f-ac-02 (TKIP), which — once the assoc
/// request was corrected to CCMP — no longer matched, so the authenticator rejected
/// M2 and the 4-way handshake timed out (deauth reason 15).
pub const STA_RSN_IE: [u8; 22] = [
    0x30, 0x14, 0x01, 0x00, 0x00, 0x0f, 0xac, 0x04, 0x01, 0x00, 0x00, 0x0f, 0xac, 0x04, 0x01, 0x00,
    0x00, 0x0f, 0xac, 0x02, 0x00, 0x00,
];

/// Parsed EAPOL-Key frame (fields borrow the input; no copy).
struct EapolKey<'a> {
    key_info: u16,
    nonce: &'a [u8], // 32
    // Parsed for completeness (documents the descriptor layout), but the EAPOL
    // Key MIC is not yet verified by this handshake — see the module note.
    #[allow(dead_code)]
    mic: &'a [u8], // 16
    key_data: &'a [u8], // encrypted GTK KDE (msg3) or empty
}

impl<'a> EapolKey<'a> {
    /// EAPOL header (4) + Key descriptor. Offsets per 802.1X/802.11i.
    fn parse(f: &'a [u8]) -> Option<EapolKey<'a>> {
        if f.len() < EAPOL_HDR + 95 {
            return None;
        }
        let d = &f[EAPOL_HDR..]; // key descriptor
        let key_info = u16::from_be_bytes([d[1], d[2]]);
        let nonce = &d[13..45];
        let mic = &d[77..93];
        let kd_len = u16::from_be_bytes([d[93], d[94]]) as usize;
        let key_data = d.get(95..95 + kd_len)?;
        Some(EapolKey { key_info, nonce, mic, key_data })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HsState {
    Idle,
    PtkStart,  // got M1, sent M2
    Done,      // got M3, sent M4, keys installed
    Failed,
}

/// Outcome of feeding one EAPOL frame.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Step {
    NeedMore,       // nothing to send yet
    Send(usize),    // wrote a response of this length into `out`
    Installed,      // handshake complete; ptk()/gtk() are valid
    Ignored,
}

/// A group key and the key id (0..=3) the AP sends group frames under. `id` is
/// [`GroupKey::NONE`] while the slot is empty.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct GroupKey {
    pub key: [u8; 16],
    pub id: u8,
}

impl GroupKey {
    pub const NONE: u8 = 0xff;
    const EMPTY: GroupKey = GroupKey { key: [0; 16], id: GroupKey::NONE };
}

/// WPA2-PSK supplicant instance (one association).
pub struct Supplicant {
    pub state: HsState,
    pmk: [u8; 32],
    aa: [u8; 6],
    sa: [u8; 6],
    snonce: Nonce,
    ptk: Ptk,
    // The group keys: [0] the newest, [1] the one before it. An AP that changes its group
    // key installs the new one under the other key id and may keep sending under the old
    // one until every station has the new one (or switch at once, before we have it), so
    // both stay usable until the next change.
    pub(crate) groups: [GroupKey; 2],
    replay: [u8; 8], // last received replay counter, echoed in our reply
    /// The highest replay counter of a message whose MIC was right.
    proven: Option<[u8; 8]>,
    /// Received packet numbers under the pairwise key and each of `groups` ([`crate::rxpn`]).
    pub(crate) rx_pair: PairPn,
    pub(crate) rx_groups: [GroupPn; 2],
}

impl Supplicant {
    pub fn new(pmk: [u8; 32], ap: [u8; 6], sta: [u8; 6], snonce: Nonce) -> Self {
        Supplicant {
            state: HsState::Idle,
            pmk,
            aa: ap,
            sa: sta,
            snonce,
            ptk: Ptk::default(),
            groups: [GroupKey::EMPTY; 2],
            replay: [0; 8],
            proven: None,
            rx_pair: PairPn::NEW,
            rx_groups: [GroupPn::NEW; 2],
        }
    }

    pub fn ptk(&self) -> &Ptk {
        &self.ptk
    }
    /// The newest group key (empty before the handshake gave one).
    pub fn gtk(&self) -> &[u8] {
        if self.groups[0].id == GroupKey::NONE {
            &[]
        } else {
            &self.groups[0].key
        }
    }

    /// Which slot holds the key the AP sends under key id `id`.
    pub(crate) fn group_slot(&self, id: u8) -> Option<usize> {
        self.groups.iter().position(|g| g.id == id)
    }

    /// Install the group key `key` for key id `id` (message 3 and the group key handshake).
    /// A new id moves the newest key to the second slot (the AP may still send under it);
    /// a new key under the newest id replaces it. A key shorter than CCMP's 16 bytes is
    /// refused. A key we still hold, in either slot and under whatever id, keeps its packet
    /// numbers and is held once.
    /// `rsc`: the Key RSC, where a new key's numbers start.
    pub(crate) fn set_gtk(&mut self, id: u8, key: &[u8], rsc: &[u8]) {
        if key.len() < 16 {
            return;
        }
        let mut k = [0u8; 16];
        k.copy_from_slice(&key[..16]);
        let g = GroupKey { key: k, id: id & 0x03 };
        let held = self.groups.iter().position(|h| h.id != GroupKey::NONE && h.key == k);
        let rx = held.map_or_else(|| GroupPn::after(rsc), |i| self.rx_groups[i]);
        if held == Some(1) || (held.is_none() && self.groups[0].id != g.id) {
            self.groups[1] = self.groups[0];
            self.rx_groups[1] = self.rx_groups[0];
        }
        self.groups[0] = g;
        self.rx_groups[0] = rx;
    }

    /// Feed a received EAPOL-Key frame. On M1 derives the PTK and emits M2; on M3
    /// verifies the MIC, unwraps the GTK, and emits M4.
    pub fn on_eapol<U: KeyUnwrap>(&mut self, frame: &[u8], unwrap: &U, out: &mut Buf<128>) -> Step {
        let Some(k) = EapolKey::parse(frame) else {
            return Step::Ignored;
        };
        // A key message counts once
        // (802.11's replay counter, noted when the MIC is right).
        let mut replay = [0u8; 8];
        replay.copy_from_slice(&frame[EAPOL_HDR + 5..EAPOL_HDR + 13]); // big-endian: compares as bytes
        if self.proven.is_some_and(|p| replay <= p) {
            return Step::Ignored;
        }
        // Echo the peer's replay counter in our reply (real authenticators require
        // M2/M4 to carry M1/M3's replay counter). It sits at descriptor offset 5..13.
        let has_mic = k.key_info & KEY_INFO_MIC != 0;
        let ver = k.key_info & 0x0007; // key-descriptor version to echo
        let rsc = &frame[EAPOL_HDR + 61..EAPOL_HDR + 69]; // the group key's last packet number
        if !has_mic && k.key_info & KEY_INFO_ACK != 0 {
            // On a link that is up, a message 1 doesn't touch the keys.
            if self.state == HsState::Done {
                return Step::Ignored;
            }
            self.replay = replay;
            // Message 1: ANonce, no MIC. Derive the PTK and emit M2 (carries the
            // pairwise key type + the STA's RSN IE in the key data).
            let mut anonce = [0u8; 32];
            anonce.copy_from_slice(k.nonce);
            self.ptk = derive_ptk(&self.pmk, &self.aa, &self.sa, &anonce, &self.snonce);
            self.rx_pair = PairPn::NEW; // a new key; no data is taken under it before message 3
            self.state = HsState::PtkStart;
            let snonce = self.snonce;
            return match self.build_reply(
                KEY_INFO_KEY_TYPE | KEY_INFO_MIC | ver,
                &snonce,
                &STA_RSN_IE,
                out,
            ) {
                Ok(n) => Step::Send(n),
                Err(_) => {
                    self.state = HsState::Failed;
                    Step::Ignored
                }
            };
        }
        if has_mic && k.key_info & KEY_INFO_INSTALL != 0 {
            // Message 3: verify MIC over the frame, then unwrap the GTK KDE. Before message 1
            // there is no key yet.
            if self.state == HsState::Idle {
                return Step::Ignored;
            }
            if !self.verify_mic(frame) {
                self.state = HsState::Failed;
                return Step::Ignored;
            }
            self.replay = replay;
            self.proven = Some(replay);
            // Real M3 key data holds several wrapped KDEs (GTK + IGTK + padding), not
            // just one — so decrypt into a full-size buffer and walk the KDE list for
            // the GTK KDE (OUI 00-0f-ac, data type 1) rather than assuming a lone KDE.
            let mut kd_buf = [0u8; 128];
            if let Ok(n) = unwrap.aes_unwrap(&self.ptk.kek, k.key_data, &mut kd_buf) {
                if let Some((id, gtk)) = find_gtk_kde(&kd_buf[..n]) {
                    self.set_gtk(id, gtk, rsc);
                }
            }
            let empty = [0u8; 32]; // M4 carries no nonce and no key data
            return match self.build_reply(
                KEY_INFO_KEY_TYPE | KEY_INFO_MIC | KEY_INFO_SECURE | ver,
                &empty,
                &[],
                out,
            ) {
                Ok(_n) => {
                    self.state = HsState::Done;
                    Step::Installed
                }
                Err(_) => {
                    self.state = HsState::Failed;
                    Step::Ignored
                }
            };
        }
        if has_mic
            && k.key_info & KEY_INFO_ACK != 0
            && k.key_info & KEY_INFO_INSTALL == 0
            && k.key_info & KEY_INFO_KEY_TYPE == 0
            && self.state == HsState::Done
        {
            // Group Key rekey, message 1 (authenticator -> STA): a 2-way handshake the AP
            // runs periodically to roll the group (broadcast/multicast) key. It carries
            // MIC + ACK + Secure with the GROUP key type (KEY_TYPE bit clear) and no
            // Install bit, and its key data is a fresh encrypted GTK KDE. If we never
            // answer it, the authenticator times out the Group Key Handshake and DEAUTHs
            // us (reason 16) — which stranded the link mid-session. Verify the MIC (KCK),
            // unwrap + install the new GTK (so we can still decrypt group traffic), and
            // reply with Group message 2 (Secure + MIC, group key type, no key data).
            if !self.verify_mic(frame) {
                return Step::Ignored; // a bad group msg must not fail the whole supplicant
            }
            self.replay = replay;
            self.proven = Some(replay);
            let mut kd_buf = [0u8; 128];
            if let Ok(n) = unwrap.aes_unwrap(&self.ptk.kek, k.key_data, &mut kd_buf) {
                if let Some((id, gtk)) = find_gtk_kde(&kd_buf[..n]) {
                    self.set_gtk(id, gtk, rsc);
                }
            }
            let empty = [0u8; 32]; // group M2 carries no nonce and no key data
            return match self.build_reply(KEY_INFO_MIC | KEY_INFO_SECURE | ver, &empty, &[], out) {
                Ok(n) => Step::Send(n), // just send the ACK; the 4-way state stays Done
                Err(_) => Step::Ignored,
            };
        }
        Step::Ignored
    }

    /// The authenticator repeats message 3 when it didn't get our message 4, in clear: it
    /// installs the keys only then. Answer it again (message 4 with this frame's replay
    /// counter), or it ends the session with reason 15, "4-way handshake timeout", 3 s later.
    /// Keys and packet numbers stay as they are: installing them again on a repeated message
    /// 3 is the KRACK attack. The frame arrives unprotected on a link that is up, so nothing
    /// but a message 3 with a valid MIC and a newer replay counter changes anything.
    pub fn on_m3_again(&mut self, frame: &[u8], out: &mut Buf<128>) -> Option<usize> {
        const M3: u16 = KEY_INFO_MIC | KEY_INFO_ACK | KEY_INFO_INSTALL | KEY_INFO_KEY_TYPE;
        let k = EapolKey::parse(frame)?;
        let replay = &frame[EAPOL_HDR + 5..EAPOL_HDR + 13]; // big-endian: compares as bytes
        if self.state != HsState::Done
            || k.key_info & M3 != M3
            || replay <= &self.replay[..]
            || !self.verify_mic(frame)
        {
            return None;
        }
        self.replay.copy_from_slice(replay);
        self.proven = Some(self.replay);
        let ver = k.key_info & 0x0007;
        self.build_reply(KEY_INFO_KEY_TYPE | KEY_INFO_MIC | KEY_INFO_SECURE | ver, &[0u8; 32], &[], out)
            .ok()
    }

    /// Diagnostic: report, without mutating state, how this frame parses under the
    /// current PTK. bits: 0=parse_ok 1=has_mic 2=install 3=ack 4=secure 5=mic_ok,
    /// 8..16 = parsed key_info.
    pub fn diag(&self, frame: &[u8]) -> u32 {
        let Some(k) = EapolKey::parse(frame) else {
            return 0;
        };
        let mut r = 1u32 | ((k.key_info as u32) << 8);
        if k.key_info & KEY_INFO_MIC != 0 {
            r |= 2;
        }
        if k.key_info & KEY_INFO_INSTALL != 0 {
            r |= 4;
        }
        if k.key_info & KEY_INFO_ACK != 0 {
            r |= 8;
        }
        if k.key_info & KEY_INFO_SECURE != 0 {
            r |= 16;
        }
        if verify_eapol_mic(&self.ptk.kck, frame) {
            r |= 32;
        }
        r
    }

    fn build_reply(
        &self,
        key_info: u16,
        nonce: &Nonce,
        key_data: &[u8],
        out: &mut Buf<128>,
    ) -> Result<usize, Overflow> {
        build_eapol_key(key_info, nonce, &self.replay, key_data, Some(&self.ptk.kck), out)
    }

    fn verify_mic(&self, frame: &[u8]) -> bool {
        verify_eapol_mic(&self.ptk.kck, frame)
    }
}

// --- shared EAPOL-Key framing (used by both supplicant and authenticator) -----

/// Build an EAPOL-Key frame (any of M1..M4): the 802.1X descriptor with the given
/// key info, nonce, and (optional) key data, then — if `kck` is given — the
/// HMAC-SHA1-128 MIC over the whole frame with the MIC field zeroed.
pub fn build_eapol_key<const N: usize>(
    key_info: u16,
    nonce: &Nonce,
    replay: &[u8; 8],
    key_data: &[u8],
    kck: Option<&[u8; 16]>,
    out: &mut Buf<N>,
) -> Result<usize, Overflow> {
    out.clear();
    out.extend(&[0x02, 0x03])?; // EAPOL version 2, type Key
    let body_len = (95 + key_data.len()) as u16;
    out.extend(&body_len.to_be_bytes())?;
    out.extend(&[0x02])?; // descriptor type: RSN
    out.extend(&key_info.to_be_bytes())?;
    out.extend(&[0x00, 0x10])?; // key length 16
    out.extend(replay)?; // replay counter — echo the peer's (required by real APs)
    out.extend(nonce)?; // 32
    out.extend(&[0u8; 16])?; // EAPOL key IV
    out.extend(&[0u8; 8])?; // key RSC
    out.extend(&[0u8; 8])?; // reserved
    let mic_pos = out.len(); // = EAPOL_HDR + 77
    out.extend(&[0u8; 16])?; // MIC (filled below)
    out.extend(&(key_data.len() as u16).to_be_bytes())?;
    out.extend(key_data)?;
    if let Some(k) = kck {
        let mut mic = [0u8; 20];
        hmac_sha1(k, &[out.as_slice()], &mut mic);
        out.as_mut_slice()[mic_pos..mic_pos + 16].copy_from_slice(&mic[..16]);
    }
    Ok(out.len())
}

/// Walk the KDE list in M3's decrypted key data and return the GTK bytes from the
/// GTK KDE (0xdd, OUI 00-0f-ac, data type 1). Skips the IGTK KDE and 0xdd/0x00
/// padding. KDE layout: dd | len | OUI(3) | type(1) | [keyid(1) rsv(1) GTK..].
fn find_gtk_kde(kd: &[u8]) -> Option<(u8, &[u8])> {
    // The (decrypted) M3 key data is a sequence of elements, NOT just KDEs: a real
    // authenticator prepends its RSN IE (EID 0x30) and may append an IGTK KDE and
    // AES-key-wrap padding, e.g.  [30 .. RSN IE][dd .. GTK KDE][dd .. IGTK KDE][dd 00..].
    // So walk every element by (id,len) and SKIP the ones that aren't the GTK KDE —
    // do not stop at the first non-0xdd byte. (The old code bailed on the leading RSN
    // IE, so the GTK was never extracted and gtk_len stayed 0 → every group-addressed
    // frame, including a broadcast DHCP OFFER, failed to decrypt. hostapd rigs hid this
    // by unicasting the OFFER under the pairwise key, never exercising the GTK.)
    let mut i = 0;
    while i + 2 <= kd.len() {
        let id = kd[i];
        let l = kd[i + 1] as usize;
        // AES-key-wrap pads with a 0xdd byte then 0x00s; a zero id or a 0xdd KDE too
        // short to hold OUI+type is that trailing padding — stop.
        if id == 0x00 || l == 0 || i + 2 + l > kd.len() {
            break;
        }
        if id == 0xdd && l >= 4 {
            let body = &kd[i + 2..i + 2 + l];
            if body[0..3] == [0x00, 0x0f, 0xac] && body[3] == 0x01 && body.len() > 6 {
                return Some((body[4] & 0x03, &body[6..])); // OUI(3) type(1) keyid(1) rsv(1) then GTK
            }
        }
        i += 2 + l; // skip this element (RSN IE, IGTK KDE, or other) and continue
    }
    None
}

/// Verify the MIC of a received EAPOL-Key frame under `kck`.
pub fn verify_eapol_mic(kck: &[u8; 16], frame: &[u8]) -> bool {
    if frame.len() < EAPOL_HDR + 93 || frame.len() > 256 {
        return false;
    }
    let mic_pos = EAPOL_HDR + 77;
    let mut tmp = [0u8; 256];
    tmp[..frame.len()].copy_from_slice(frame);
    for b in &mut tmp[mic_pos..mic_pos + 16] {
        *b = 0;
    }
    let mut mac = [0u8; 20];
    hmac_sha1(kck, &[&tmp[..frame.len()]], &mut mac);
    mac[..16] == frame[mic_pos..mic_pos + 16]
}

/// Parse the fields of an EAPOL-Key frame: (key_info, nonce, key_data).
pub fn parse_eapol(frame: &[u8]) -> Option<(u16, &[u8], &[u8])> {
    let k = EapolKey::parse(frame)?;
    Some((k.key_info, k.nonce, k.key_data))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hex(s: &str) -> [u8; 32] {
        let mut o = [0u8; 32];
        let b = s.as_bytes();
        for i in 0..s.len() / 2 {
            let h = |c: u8| (c as char).to_digit(16).unwrap() as u8;
            o[i] = (h(b[i * 2]) << 4) | h(b[i * 2 + 1]);
        }
        o
    }

    #[test]
    fn gtk_kde_after_rsn_ie() {
        // A realistic decrypted M3 key data: RSN IE (EID 0x30) FIRST, then the GTK KDE
        // (dd 16 00-0f-ac 01 keyid rsv <16-byte GTK>), then an IGTK KDE, then key-wrap
        // padding (dd 00…). The GTK must be found past the leading RSN IE + skipping IGTK.
        let gtk = [
            0xa0, 0xa1, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xab, 0xac, 0xad,
            0xae, 0xaf,
        ];
        let mut kd = vec![
            0x30, 0x14, 0x01, 0x00, 0x00, 0x0f, 0xac, 0x04, 0x01, 0x00, 0x00, 0x0f, 0xac, 0x04,
            0x01, 0x00, 0x00, 0x0f, 0xac, 0x02, 0x00, 0x00, // RSN IE (22 bytes)
        ];
        kd.extend_from_slice(&[0xdd, 0x16, 0x00, 0x0f, 0xac, 0x01, 0x01, 0x00]); // GTK KDE hdr, keyid 1
        kd.extend_from_slice(&gtk);
        kd.extend_from_slice(&[0xdd, 0x1c, 0x00, 0x0f, 0xac, 0x09, 0x00, 0x00]); // IGTK KDE (skip it)
        kd.extend_from_slice(&[0u8; 24]);
        kd.extend_from_slice(&[0xdd, 0x00]); // key-wrap padding
        assert_eq!(find_gtk_kde(&kd), Some((1, &gtk[..])));
    }

    #[test]
    fn gtk_kde_lone() {
        // The minimal (hostapd-style) case the old parser handled: a lone GTK KDE.
        let mut kd = vec![0xdd, 0x16, 0x00, 0x0f, 0xac, 0x01, 0x02, 0x00];
        let gtk = [0x11u8; 16];
        kd.extend_from_slice(&gtk);
        assert_eq!(find_gtk_kde(&kd), Some((2, &gtk[..])));
    }

    #[test]
    fn sha1_fips_vector() {
        // FIPS 180: SHA1("abc")
        assert_eq!(&sha1(b"abc"), &hex("a9993e364706816aba3e25717850c26c9cd0d89d")[..20]);
    }

    #[test]
    fn hmac_sha1_rfc2202() {
        // RFC 2202 test case 2: key="Jefe", data="what do ya want for nothing?"
        let mut out = [0u8; 20];
        hmac_sha1(b"Jefe", &[b"what do ya want for nothing?"], &mut out);
        assert_eq!(&out, &hex("effcdf6ae5eb2fa2d27416d5f184df9c259a7c79")[..20]);
    }

    #[test]
    fn pbkdf2_rfc6070() {
        // RFC 6070: P="password", S="salt", c=1, dkLen=20
        let mut out = [0u8; 20];
        pbkdf2_sha1(b"password", b"salt", 1, &mut out);
        assert_eq!(&out, &hex("0c60c80f961f0e71f3a9b524af6012062fe037a6")[..20]);
    }

    #[test]
    fn wpa2_pmk_documented_vector() {
        // 802.11i / wpa_passphrase: passphrase="password", ssid="IEEE"
        let k = pmk(b"password", b"IEEE");
        assert_eq!(&k, &hex("f42c6fc52df0ebef9ebb4b90b38a5f902e83fe1b135a70e23aed762e9710a12e"));
    }

    #[test]
    fn incremental_pmk_matches_oneshot() {
        // The chunked PmkDeriv must be bit-identical to pmk() for any chunk size, including ones
        // that don't divide the 4096-iter blocks evenly (exercises the block-boundary handling).
        for chunk in [1u32, 7, 64, 100, 4096, 9000] {
            let mut d = PmkDeriv::new(b"password", b"IEEE");
            let mut guard = 0;
            while !d.step(chunk) {
                guard += 1;
                assert!(guard < 100_000, "PmkDeriv did not converge for chunk={chunk}");
            }
            assert_eq!(d.pmk(), pmk(b"password", b"IEEE"), "chunk={chunk}");
        }
    }

    struct NoUnwrap;
    impl KeyUnwrap for NoUnwrap {
        fn aes_unwrap(&self, _k: &[u8; 16], w: &[u8], out: &mut [u8]) -> Result<usize, ()> {
            let n = w.len().min(out.len());
            out[..n].copy_from_slice(&w[..n]);
            Ok(n)
        }
    }

    // Build a minimal EAPOL-Key frame for the test handshake.
    fn eapol(key_info: u16, nonce: &[u8; 32], mic: Option<&[u8; 16]>) -> [u8; 99] {
        let mut f = [0u8; 99];
        f[0] = 0x02;
        f[1] = 0x03;
        f[2..4].copy_from_slice(&95u16.to_be_bytes());
        f[4] = 0x02; // RSN
        f[5..7].copy_from_slice(&key_info.to_be_bytes());
        f[7..9].copy_from_slice(&16u16.to_be_bytes());
        f[4 + 13..4 + 45].copy_from_slice(nonce); // nonce at descriptor+13
        if let Some(m) = mic {
            f[4 + 77..4 + 93].copy_from_slice(m);
        }
        f
    }

    #[test]
    fn four_way_reaches_installed() {
        let pmk = [0x11u8; 32];
        let ap = [0xa0, 0xa1, 0xa2, 0xa3, 0xa4, 0xa5];
        let sta = [0xb0, 0xb1, 0xb2, 0xb3, 0xb4, 0xb5];
        let snonce = [0xc0u8; 32];
        let anonce = [0xe0u8; 32];
        let mut sup = Supplicant::new(pmk, ap, sta, snonce);

        // M1: ANonce, ACK, no MIC.
        let m1 = eapol(KEY_INFO_ACK, &anonce, None);
        let mut out: Buf<128> = Buf::new();
        assert!(matches!(sup.on_eapol(&m1, &NoUnwrap, &mut out), Step::Send(_)));
        assert_eq!(sup.state, HsState::PtkStart);
        // PTK was derived; KCK is non-zero.
        assert_ne!(sup.ptk().kck, [0u8; 16]);

        // M3: MIC + INSTALL. Compute a valid MIC with the derived KCK so verify passes.
        let mut m3 = eapol(KEY_INFO_MIC | KEY_INFO_INSTALL, &anonce, None);
        let mut mic = [0u8; 20];
        hmac_sha1(&sup.ptk().kck, &[&m3[..]], &mut mic); // MIC field is already zero
        m3[4 + 77..4 + 93].copy_from_slice(&mic[..16]);
        let mut out2: Buf<128> = Buf::new();
        let step = sup.on_eapol(&m3, &NoUnwrap, &mut out2);
        assert!(matches!(step, Step::Installed));
        assert_eq!(sup.state, HsState::Done);
    }

    /// A supplicant that finished the 4-way with message 3 at replay counter `n`.
    fn connected(n: u8) -> Supplicant {
        let mut sup = Supplicant::new([0x11u8; 32], [0xa0; 6], [0xb0; 6], [0xc0u8; 32]);
        let mut out: Buf<128> = Buf::new();
        let m1 = eapol(KEY_INFO_ACK, &[0xe0u8; 32], None);
        assert!(matches!(sup.on_eapol(&m1, &NoUnwrap, &mut out), Step::Send(_)));
        let mut out: Buf<128> = Buf::new();
        assert!(matches!(sup.on_eapol(&m3(&sup, n), &NoUnwrap, &mut out), Step::Installed));
        sup
    }

    /// Message 3 with replay counter `n` and a MIC valid under `sup`'s KCK.
    fn m3(sup: &Supplicant, n: u8) -> [u8; 99] {
        let info = KEY_INFO_MIC | KEY_INFO_ACK | KEY_INFO_INSTALL | KEY_INFO_KEY_TYPE | KEY_INFO_SECURE | 2;
        signed(sup, info, n)
    }

    fn signed(sup: &Supplicant, info: u16, n: u8) -> [u8; 99] {
        let mut f = eapol(info, &[0xe0u8; 32], None);
        f[EAPOL_HDR + 12] = n; // the replay counter's last byte
        let mut mic = [0u8; 20];
        hmac_sha1(&sup.ptk().kck, &[&f[..]], &mut mic);
        f[4 + 77..4 + 93].copy_from_slice(&mic[..16]);
        f
    }

    #[test]
    fn a_repeated_m3_gets_m4_again_and_no_key_changes() {
        let mut sup = connected(2);
        let (tk, kck, gtk) = (sup.ptk().tk, sup.ptk().kck, sup.gtk().to_vec());
        for n in [3u8, 4, 5] {
            let mut out: Buf<128> = Buf::new();
            let again = m3(&sup, n);
            assert!(sup.on_m3_again(&again, &mut out).is_some());
            let m4 = out.as_slice();
            assert_eq!(m4[EAPOL_HDR + 12], n, "message 4 echoes the repeat's replay counter");
            assert!(verify_eapol_mic(&kck, m4));
            let info = u16::from_be_bytes([m4[5], m4[6]]);
            assert_eq!(info & (KEY_INFO_ACK | KEY_INFO_INSTALL), 0);
        }
        assert_eq!((sup.ptk().tk, sup.ptk().kck, sup.gtk().to_vec()), (tk, kck, gtk));
        assert_eq!(sup.state, HsState::Done);
    }

    #[test]
    fn nothing_else_in_clear_changes_a_link_that_is_up() {
        let mut sup = connected(2);
        let tk = sup.ptk().tk;
        let old = m3(&sup, 2);
        let mut forged = m3(&sup, 9);
        forged[4 + 80] ^= 1; // the MIC
        let m1 = eapol(KEY_INFO_ACK, &[0x55u8; 32], None); // would derive another PTK
        let group = signed(&sup, KEY_INFO_MIC | KEY_INFO_ACK | KEY_INFO_SECURE | 2, 9);
        for f in [&old[..], &forged[..], &m1[..], &group[..], &old[..40]] {
            let mut out: Buf<128> = Buf::new();
            assert_eq!(sup.on_m3_again(f, &mut out), None);
        }
        assert_eq!((sup.ptk().tk, sup.state), (tk, HsState::Done));
        let mut out: Buf<128> = Buf::new();
        let next = m3(&sup, 3); // a forgery's counter must not shut out the real repeat
        assert!(sup.on_m3_again(&next, &mut out).is_some());
    }

    #[test]
    fn a_repeated_m3_before_the_first_is_not_answered() {
        let mut sup = Supplicant::new([0x11u8; 32], [0xa0; 6], [0xb0; 6], [0xc0u8; 32]);
        let mut out: Buf<128> = Buf::new();
        let f = m3(&sup, 1);
        assert_eq!(sup.on_m3_again(&f, &mut out), None);
    }
}
