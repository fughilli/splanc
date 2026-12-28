//! SAE (WPA3-Personal's password authentication, IEEE 802.11-2020 12.4), station side,
//! group 19 (P-256): both ways to derive the password element, the commit and confirm frames,
//! and the PMK the 4-way handshake then runs on. Allocation-free; no radio and no clock: the
//! caller sends what [`Sae`] writes, feeds it the AP's Authentication frames, and re-sends.
//!
//! Hashing and scalar multiplication come from the caller ([`Prims`]): the SHA-256 and the ECC
//! accelerator TLS already uses on the device, plain Rust in host tests.
//!
//! Its own crate so that it can be built for size (#2032): it runs during a join only.

#![cfg_attr(not(test), no_std)]

pub mod join;
pub mod link;
pub mod p256;
pub mod rsn;

use p256::{Fe, Limbs, Point};

/// What SAE takes from the platform.
pub trait Prims {
    /// SHA-256 over the concatenation of `parts`.
    fn sha256(parts: &[&[u8]]) -> [u8; 32];
    /// `k * p`; `None` for the point at infinity.
    fn mul(k: &Limbs, p: &Point) -> Option<Point>;
}

/// The most parts [`hmac`] takes.
const HMAC_PARTS: usize = 6;

/// HMAC-SHA256 over the concatenation of `parts` (at most [`HMAC_PARTS`]). Every key here is
/// at most 64 bytes (a longer one would be cut).
pub fn hmac<P: Prims>(key: &[u8], parts: &[&[u8]]) -> [u8; 32] {
    let mut pad = [0x36u8; 64];
    for (p, k) in pad.iter_mut().zip(key) {
        *p ^= k;
    }
    let mut v: [&[u8]; HMAC_PARTS + 1] = [&[]; HMAC_PARTS + 1];
    v[0] = &pad;
    v[1..1 + parts.len()].copy_from_slice(parts);
    let inner = P::sha256(&v[..1 + parts.len()]);
    for p in pad.iter_mut() {
        *p ^= 0x36 ^ 0x5c;
    }
    P::sha256(&[&pad, &inner])
}

/// KDF-SHA256 (IEEE 802.11-2020 12.7.1.7.2): `out.len() * 8` bits from `key`.
pub fn kdf<P: Prims>(key: &[u8], label: &[u8], context: &[u8], out: &mut [u8]) {
    let bits = ((out.len() * 8) as u16).to_le_bytes();
    for (i, chunk) in out.chunks_mut(32).enumerate() {
        let n = (i as u16 + 1).to_le_bytes();
        let h = hmac::<P>(key, &[&n, label, context, &bits]);
        chunk.copy_from_slice(&h[..chunk.len()]);
    }
}

pub type Mac = [u8; 6];

/// The two addresses, higher one first.
fn max_min(a: &Mac, b: &Mac) -> [u8; 12] {
    let (hi, lo) = if a > b { (a, b) } else { (b, a) };
    let mut o = [0u8; 12];
    o[..6].copy_from_slice(hi);
    o[6..].copy_from_slice(lo);
    o
}

/// How the password element is derived. The AP says which it takes (its RSNX element).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Method {
    HuntAndPeck,
    HashToElement,
}

/// Hunting and pecking always runs this many tries, whichever one hits (the standard's
/// minimum k); it goes on only if all of them missed (a 1 in 2^40 password and address pair).
const HNP_TRIES: u8 = 40;

/// The password element, derived in steps short enough to share the CPU: the slowest is about
/// a thousand field multiplications.
pub struct PweJob {
    method: Method,
    pass: [u8; 64],
    pass_len: usize,
    ssid: [u8; 32],
    ssid_len: usize,
    addrs: [u8; 12],
    n: u8,
    // Hunting and pecking: the first hit, and whether there was one (as a mask).
    found: u32,
    x: Limbs,
    odd: u32,
    // Hash-to-element: the points so far.
    p1: Point,
    p2: Point,
}

/// Where a [`PweJob`] stands.
pub enum PweStep {
    More,
    Ready(Point),
    /// No element (hunting and pecking ran out of tries: not in practice).
    Failed,
}

const NO_POINT: Point = Point { x: [0; 8], y: [0; 8] };

impl PweJob {
    pub fn new(method: Method, ssid: &[u8], pass: &[u8], own: &Mac, peer: &Mac) -> Self {
        let (sl, pl) = (ssid.len().min(32), pass.len().min(64));
        let mut j = PweJob {
            method,
            pass: [0; 64],
            pass_len: pl,
            ssid: [0; 32],
            ssid_len: sl,
            addrs: max_min(own, peer),
            n: 0,
            found: 0,
            x: [0; 8],
            odd: 0,
            p1: NO_POINT,
            p2: NO_POINT,
        };
        j.pass[..pl].copy_from_slice(&pass[..pl]);
        j.ssid[..sl].copy_from_slice(&ssid[..sl]);
        j
    }

    pub fn step<P: Prims>(&mut self) -> PweStep {
        match self.method {
            Method::HuntAndPeck => self.step_hnp::<P>(),
            Method::HashToElement => self.step_h2e::<P>(),
        }
    }

    fn step_hnp<P: Prims>(&mut self) -> PweStep {
        if self.n >= HNP_TRIES && self.found != 0 {
            return PweStep::Ready(p256::lift_x(&self.x, self.odd));
        }
        if self.n == u8::MAX {
            return PweStep::Failed;
        }
        self.n += 1;
        let seed = hmac::<P>(&self.addrs, &[&self.pass[..self.pass_len], &[self.n]]);
        let mut v = [0u8; 32];
        kdf::<P>(&seed, b"SAE Hunting and Pecking", &p256::P_BE, &mut v);
        let x = p256::from_be(&v);
        // Every try does the same work; only the first hit is kept.
        let take = core::hint::black_box(p256::is_x(&x) & !self.found);
        for (d, s) in self.x.iter_mut().zip(&x) {
            *d ^= (*d ^ s) & take;
        }
        self.odd ^= (self.odd ^ (seed[31] & 1) as u32) & take;
        self.found |= take;
        PweStep::More
    }

    fn h2e_point<P: Prims>(&self, label: &[u8]) -> Point {
        let seed = hmac::<P>(&self.ssid[..self.ssid_len], &[&self.pass[..self.pass_len]]);
        // HKDF-Expand to 48 bytes.
        let t1 = hmac::<P>(&seed, &[label, &[1]]);
        let t2 = hmac::<P>(&seed, &[&t1, label, &[2]]);
        let mut u = [0u8; 48];
        u[..32].copy_from_slice(&t1);
        u[32..].copy_from_slice(&t2[..16]);
        p256::sswu(&Fe::from_be48(&u))
    }

    fn step_h2e<P: Prims>(&mut self) -> PweStep {
        self.n += 1;
        match self.n {
            1 => self.p1 = self.h2e_point::<P>(b"SAE Hash to Element u1 P1"),
            2 => self.p2 = self.h2e_point::<P>(b"SAE Hash to Element u2 P2"),
            _ => {
                let val = p256::scalar_from_hash(&p256::from_be(&hmac::<P>(&[0; 32], &[&self.addrs])));
                let pwe = self.p1.add(&self.p2).and_then(|pt| P::mul(&val, &pt));
                return pwe.map_or(PweStep::Failed, PweStep::Ready);
            }
        }
        PweStep::More
    }
}

// --- the exchange ------------------------------------------------------------

/// 802.11 status codes SAE uses.
pub mod status {
    pub const SUCCESS: u16 = 0;
    pub const CHALLENGE_FAIL: u16 = 15;
    pub const ANTI_CLOGGING_TOKEN: u16 = 76;
    pub const UNSUPPORTED_GROUP: u16 = 77;
    pub const HASH_TO_ELEMENT: u16 = 126;
}

const ALG_SAE: u16 = 3;
const GROUP: u16 = 19;
/// The longest anti-clogging token kept (hostapd's are 32 bytes).
pub const TOKEN_MAX: usize = 128;
/// Room for any Authentication frame body [`Sae`] writes.
pub const AUTH_BODY_MAX: usize = 8 + 3 + TOKEN_MAX + 96;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Event {
    /// Not for this exchange, malformed, or a repeat that needs nothing.
    Ignored,
    /// Send [`Sae::write`]'s frame now (the commit with the AP's token, or the confirm).
    Send,
    /// Both sides proved the password: associate with [`Sae::pmk`].
    Accepted,
    /// The AP's proof, or ours in its eyes, doesn't fit: another password.
    WrongPassword,
    /// The AP refused with this status.
    Refused(u16),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum State {
    Committed,
    Confirmed,
    Accepted,
}

pub struct Sae {
    state: State,
    h2e: bool,
    pwe: Point,
    rand: Limbs,
    scalar: Limbs,
    element: Point,
    peer: [u8; 96], // the AP's commit scalar and element
    kck: [u8; 32],
    pmk: [u8; 32],
    pmkid: [u8; 16],
    sent_confirms: u16,
    token: [u8; TOKEN_MAX],
    token_len: usize,
}

fn le16(b: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_le_bytes([*b.get(at)?, *b.get(at + 1)?]))
}

/// Constant-time equality.
fn same(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && core::hint::black_box(a.iter().zip(b).fold(0, |d, (x, y)| d | (x ^ y))) == 0
}

impl Sae {
    /// Start an exchange. `rand` and `mask` are 32 fresh random bytes each; `None` if they
    /// don't make a valid commit (about 1 in 2^32: draw again).
    pub fn new<P: Prims>(method: Method, pwe: &Point, rand: &[u8; 32], mask: &[u8; 32]) -> Option<Sae> {
        let (rand, mask) = (p256::from_be(rand), p256::from_be(mask));
        if !p256::scalar_ok(&rand) || !p256::scalar_ok(&mask) {
            return None;
        }
        let scalar = p256::scalar_add(&rand, &mask);
        if !p256::scalar_ok(&scalar) {
            return None;
        }
        Some(Sae {
            state: State::Committed,
            h2e: method == Method::HashToElement,
            pwe: *pwe,
            rand,
            scalar,
            element: P::mul(&mask, pwe)?.neg(),
            peer: [0; 96],
            kck: [0; 32],
            pmk: [0; 32],
            pmkid: [0; 16],
            sent_confirms: 0,
            token: [0; TOKEN_MAX],
            token_len: 0,
        })
    }

    pub fn pmk(&self) -> &[u8; 32] {
        &self.pmk
    }

    pub fn pmkid(&self) -> &[u8; 16] {
        &self.pmkid
    }

    fn own(&self) -> [u8; 96] {
        let mut o = [0u8; 96];
        o[..32].copy_from_slice(&p256::to_be(&self.scalar));
        o[32..].copy_from_slice(&self.element.to_be());
        o
    }

    /// Write the frame this side has to send (or send again) now, from the algorithm number
    /// on: the commit until the AP's arrived, then the confirm. Returns its length.
    pub fn write<P: Prims>(&mut self, out: &mut [u8; AUTH_BODY_MAX]) -> usize {
        let mut n = 0;
        let mut put = |b: &[u8]| {
            out[n..n + b.len()].copy_from_slice(b);
            n += b.len();
        };
        put(&ALG_SAE.to_le_bytes());
        if self.state == State::Committed {
            put(&1u16.to_le_bytes());
            put(&(if self.h2e { status::HASH_TO_ELEMENT } else { status::SUCCESS }).to_le_bytes());
            put(&GROUP.to_le_bytes());
            let token = &self.token[..self.token_len];
            if !self.h2e {
                put(token);
            }
            put(&self.own());
            if self.h2e && !token.is_empty() {
                // Anti-Clogging Token Container element: 255, length, extension 93.
                put(&[255, token.len() as u8 + 1, 93]);
                put(token);
            }
        } else {
            self.sent_confirms = self.sent_confirms.saturating_add(1);
            let sc = self.sent_confirms.to_le_bytes();
            put(&2u16.to_le_bytes());
            put(&status::SUCCESS.to_le_bytes());
            put(&sc);
            put(&hmac::<P>(&self.kck, &[&sc, &self.own(), &self.peer]));
        }
        n
    }

    /// Feed an Authentication frame from the AP: its body, from the algorithm number on
    /// (trailing bytes are fine).
    pub fn on_auth<P: Prims>(&mut self, body: &[u8]) -> Event {
        let (Some(ALG_SAE), Some(seq), Some(st)) = (le16(body, 0), le16(body, 2), le16(body, 4)) else {
            return Event::Ignored;
        };
        let rest = &body[6..];
        match (seq, self.state) {
            (1, State::Committed) => self.on_commit::<P>(st, rest),
            // The AP repeats its commit: our confirm got lost.
            (1, State::Confirmed) if rest.get(2..98).is_some_and(|c| c == self.peer) => Event::Send,
            (2, State::Confirmed) => self.on_confirm::<P>(st, rest),
            _ => Event::Ignored,
        }
    }

    fn on_commit<P: Prims>(&mut self, st: u16, rest: &[u8]) -> Event {
        let expect = if self.h2e { status::HASH_TO_ELEMENT } else { status::SUCCESS };
        if st == status::ANTI_CLOGGING_TOKEN {
            return self.on_token(rest);
        }
        if st != expect {
            // Success and hash-to-element are both commits: the wrong kind is no refusal.
            return if st == status::SUCCESS || st == status::HASH_TO_ELEMENT { Event::Ignored } else { Event::Refused(st) };
        }
        let (Some(GROUP), Some(c)) = (le16(rest, 0), rest.get(2..98)) else {
            return Event::Ignored;
        };
        let mut peer = [0u8; 96];
        peer.copy_from_slice(c);
        if peer == self.own() {
            return Event::Ignored; // our own commit sent back
        }
        let (mut s, mut e) = ([0u8; 32], [0u8; 64]);
        s.copy_from_slice(&peer[..32]);
        e.copy_from_slice(&peer[32..]);
        let s = p256::from_be(&s);
        if !p256::scalar_ok(&s) {
            return Event::Ignored;
        }
        // K = rand * (peer scalar * PWE + peer element); its x is the shared secret.
        let Some(k) = Point::from_be(&e)
            .and_then(|e| P::mul(&s, &self.pwe)?.add(&e))
            .and_then(|q| P::mul(&self.rand, &q))
        else {
            return Event::Ignored;
        };
        let seed = hmac::<P>(&[0; 32], &[&p256::to_be(&k.x)]);
        let sum = p256::to_be(&p256::scalar_add(&self.scalar, &s));
        let mut keys = [0u8; 64];
        kdf::<P>(&seed, b"SAE KCK and PMK", &sum, &mut keys);
        self.kck.copy_from_slice(&keys[..32]);
        self.pmk.copy_from_slice(&keys[32..]);
        self.pmkid.copy_from_slice(&sum[..16]);
        self.peer = peer;
        self.state = State::Confirmed;
        Event::Send
    }

    fn on_token(&mut self, rest: &[u8]) -> Event {
        let Some(GROUP) = le16(rest, 0) else {
            return Event::Ignored;
        };
        let t = &rest[2..];
        let t = if self.h2e {
            match t {
                [255, len, 93, t @ ..] if *len >= 1 => t.get(..*len as usize - 1),
                _ => None,
            }
        } else {
            Some(t)
        };
        match t {
            Some(t) if !t.is_empty() && t.len() <= TOKEN_MAX => {
                self.token[..t.len()].copy_from_slice(t);
                self.token_len = t.len();
                Event::Send
            }
            _ => Event::Ignored,
        }
    }

    fn on_confirm<P: Prims>(&mut self, st: u16, rest: &[u8]) -> Event {
        if st == status::CHALLENGE_FAIL {
            return Event::WrongPassword;
        }
        if st != status::SUCCESS {
            return Event::Refused(st);
        }
        let Some(c) = rest.get(..34) else {
            return Event::Ignored;
        };
        if !same(&hmac::<P>(&self.kck, &[&c[..2], &self.peer, &self.own()]), &c[2..]) {
            return Event::WrongPassword;
        }
        self.state = State::Accepted;
        self.rand = [0; 8];
        self.kck = [0; 32];
        Event::Accepted
    }
}

/// Plain Rust [`Prims`] for host tests: slow, and the multiplication is not constant-time.
#[cfg(test)]
pub mod soft {
    use super::*;

    pub struct Soft;

    impl Prims for Soft {
        fn sha256(parts: &[&[u8]]) -> [u8; 32] {
            sha256(&parts.concat())
        }
        fn mul(k: &Limbs, p: &Point) -> Option<Point> {
            let mut r: Option<Point> = None;
            for i in (0..256).rev() {
                r = r.and_then(|r| r.add(&r));
                if k[i / 32] >> (i % 32) & 1 == 1 {
                    r = match r {
                        Some(r) => r.add(p),
                        None => Some(*p),
                    };
                }
            }
            r
        }
    }

    fn sha256(data: &[u8]) -> [u8; 32] {
        // The constants are the first 32 bits of the fractional parts of the square (H) and
        // cube (K) roots of the first primes.
        let primes: Vec<u128> = (2u128..).filter(|n| (2..*n).all(|d| n % d != 0)).take(64).collect();
        let root = |v: u128, e: u32| {
            let (mut lo, mut hi) = (0u128, 1u128 << 40);
            while hi - lo > 1 {
                let m = (lo + hi) / 2;
                if m.checked_pow(e).is_some_and(|x| x <= v) { lo = m } else { hi = m }
            }
            lo as u32
        };
        let k: Vec<u32> = primes.iter().map(|p| root(p << 96, 3)).collect();
        let mut h: Vec<u32> = primes[..8].iter().map(|p| root(p << 64, 2)).collect();
        let mut m = data.to_vec();
        m.push(0x80);
        while m.len() % 64 != 56 {
            m.push(0);
        }
        m.extend((data.len() as u64 * 8).to_be_bytes());
        for b in m.chunks(64) {
            let mut w: Vec<u32> = b.chunks(4).map(|c| u32::from_be_bytes(c.try_into().unwrap())).collect();
            for i in 16..64 {
                let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
                let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
                w.push(w[i - 16].wrapping_add(s0).wrapping_add(w[i - 7]).wrapping_add(s1));
            }
            let mut v = h.clone();
            for i in 0..64 {
                let s1 = v[4].rotate_right(6) ^ v[4].rotate_right(11) ^ v[4].rotate_right(25);
                let t1 = v[7].wrapping_add(s1).wrapping_add((v[4] & v[5]) ^ (!v[4] & v[6])).wrapping_add(k[i]).wrapping_add(w[i]);
                let s0 = v[0].rotate_right(2) ^ v[0].rotate_right(13) ^ v[0].rotate_right(22);
                let t2 = s0.wrapping_add((v[0] & v[1]) ^ (v[0] & v[2]) ^ (v[1] & v[2]));
                v.rotate_right(1);
                v[4] = v[4].wrapping_add(t1);
                v[0] = t1.wrapping_add(t2);
            }
            for (a, b) in h.iter_mut().zip(v) {
                *a = a.wrapping_add(b);
            }
        }
        let mut o = [0u8; 32];
        for (c, w) in o.chunks_mut(4).zip(h) {
            c.copy_from_slice(&w.to_be_bytes());
        }
        o
    }
}

#[cfg(test)]
mod tests;
