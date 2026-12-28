//! The P-256 arithmetic SAE needs on top of a scalar multiplication: the base field, point
//! addition, and the two ways to turn a password into a point (`sae.rs` drives them).
//!
//! Scalar multiplication itself is NOT here: on the device it is the chip's ECC accelerator
//! (already in the image for TLS), reached through [`Prims`](crate::sae::Prims).
//!
//! Everything that touches a password-derived value runs in constant time: no branch and no
//! memory index depends on one. The only variable-time inputs are public (exponents).

/// 256-bit little-endian limbs.
pub type Limbs = [u32; 8];

const P: Limbs = [0xffffffff, 0xffffffff, 0xffffffff, 0, 0, 0, 1, 0xffffffff];
/// The group order r.
const N: Limbs = [
    0xfc632551, 0xf3b9cac2, 0xa7179e84, 0xbce6faad, 0xffffffff, 0xffffffff, 0, 0xffffffff,
];
// Montgomery form of: b; Z = -10; -b / a; b / (Z a).
const B_MONT: Limbs = [
    0x29c4bddf, 0xd89cdf62, 0x78843090, 0xacf005cd, 0xf7212ed6, 0xe5a220ab, 0x04874834, 0xdc30061d,
];
const Z_MONT: Limbs = [0xfffffff5, 0xffffffff, 0xffffffff, 0xa, 0, 0, 0xb, 0xfffffff5];
const NEG_B_OVER_A: Limbs = [
    0x6341949f, 0x9d899fcb, 0x7d816585, 0x8efaac9a, 0xa7b5ba47, 0xa1e0b58e, 0x01826d67, 0xf4100209,
];
const B_OVER_ZA: Limbs = [
    0xf0535ba9, 0x5c8dc32d, 0x8c8cf08d, 0xc17f77a9, 0x43f892a0, 0x7696788e, 0x99c03e24, 0x98680033,
];
/// 2^512 mod p: takes a value into Montgomery form.
const RR: Limbs = [3, 0, 0xffffffff, 0xfffffffb, 0xfffffffe, 0xffffffff, 0xfffffffd, 4];

/// `a - b` and the borrow (0 or 1).
fn sub_limbs(a: &Limbs, b: &Limbs) -> (Limbs, u32) {
    let mut r = [0u32; 8];
    let mut borrow = 0u32;
    for i in 0..8 {
        let t = (a[i] as u64).wrapping_sub(b[i] as u64).wrapping_sub(borrow as u64);
        r[i] = t as u32;
        borrow = (t >> 63) as u32;
    }
    (r, borrow)
}

/// `a + b` and the carry.
fn add_limbs(a: &Limbs, b: &Limbs) -> (Limbs, u32) {
    let mut r = [0u32; 8];
    let mut carry = 0u64;
    for i in 0..8 {
        let t = a[i] as u64 + b[i] as u64 + carry;
        r[i] = t as u32;
        carry = t >> 32;
    }
    (r, carry as u32)
}

/// `a` if `mask` is all ones, `b` if it is 0. The mask is hidden from the optimizer, which
/// could otherwise turn the selection back into a branch.
fn select(mask: u32, a: &Limbs, b: &Limbs) -> Limbs {
    let mask = core::hint::black_box(mask);
    let mut r = [0u32; 8];
    for i in 0..8 {
        r[i] = (a[i] & mask) | (b[i] & !mask);
    }
    r
}

/// All ones if `a` is zero, else 0.
fn zero_mask(a: &Limbs) -> u32 {
    let mut d = 0u32;
    for x in a {
        d |= x;
    }
    ((d | d.wrapping_neg()) >> 31).wrapping_sub(1)
}

/// `carry:a mod m` for `carry:a < 2m`.
fn reduce_once(a: &Limbs, carry: u32, m: &Limbs) -> Limbs {
    let (s, borrow) = sub_limbs(a, m);
    // Keep `a` only if the subtraction went below zero and there was no carry to pay for it.
    select((borrow & (carry ^ 1)).wrapping_neg(), a, &s)
}

pub fn from_be(b: &[u8; 32]) -> Limbs {
    let mut r = [0u32; 8];
    for (i, w) in r.iter_mut().enumerate() {
        let o = 28 - 4 * i;
        *w = u32::from_be_bytes([b[o], b[o + 1], b[o + 2], b[o + 3]]);
    }
    r
}

pub fn to_be(a: &Limbs) -> [u8; 32] {
    let mut o = [0u8; 32];
    for (i, w) in a.iter().enumerate() {
        o[28 - 4 * i..32 - 4 * i].copy_from_slice(&w.to_be_bytes());
    }
    o
}

// --- scalars (mod r) ---------------------------------------------------------

/// `a + b mod r`, for `a`, `b` below r.
pub fn scalar_add(a: &Limbs, b: &Limbs) -> Limbs {
    let (s, c) = add_limbs(a, b);
    reduce_once(&s, c, &N)
}

/// Whether `1 < a < r`: what SAE demands of rand, mask and both commit scalars.
pub fn scalar_ok(a: &Limbs) -> bool {
    let mut hi = *a;
    hi[0] &= !1;
    sub_limbs(a, &N).1 == 1 && zero_mask(&hi) == 0
}

/// `(a mod (r - 1)) + 1`, for any 256-bit `a`.
pub fn scalar_from_hash(a: &Limbs) -> Limbs {
    let mut m = N;
    m[0] -= 1;
    let r = reduce_once(a, 0, &m);
    add_limbs(&r, &[1, 0, 0, 0, 0, 0, 0, 0]).0
}

// --- the field (mod p), in Montgomery form -----------------------------------

#[derive(Clone, Copy)]
pub struct Fe(Limbs);

impl Fe {
    pub const ZERO: Fe = Fe([0; 8]);
    pub const ONE: Fe = Fe([1, 0, 0, 0xffffffff, 0xffffffff, 0xffffffff, 0xfffffffe, 0]);
    const B: Fe = Fe(B_MONT);

    /// Any 256-bit number, taken mod p.
    pub fn from_limbs(a: &Limbs) -> Fe {
        Fe(mont_mul(a, &RR))
    }

    /// 48 big-endian bytes, taken mod p (hash-to-element's u).
    pub fn from_be48(b: &[u8; 48]) -> Fe {
        let mut hi = [0u8; 32];
        hi[16..].copy_from_slice(&b[..16]);
        let mut lo = [0u8; 32];
        lo.copy_from_slice(&b[16..]);
        // hi * 2^256 + lo: a second trip through RR multiplies by 2^256.
        Fe(mont_mul(&Fe::from_limbs(&from_be(&hi)).0, &RR)).add(&Fe::from_limbs(&from_be(&lo)))
    }

    pub fn to_limbs(self) -> Limbs {
        mont_mul(&self.0, &[1, 0, 0, 0, 0, 0, 0, 0])
    }

    pub fn add(&self, o: &Fe) -> Fe {
        let (s, c) = add_limbs(&self.0, &o.0);
        Fe(reduce_once(&s, c, &P))
    }

    pub fn sub(&self, o: &Fe) -> Fe {
        let (s, borrow) = sub_limbs(&self.0, &o.0);
        let (t, _) = add_limbs(&s, &P);
        Fe(select(borrow.wrapping_neg(), &t, &s))
    }

    pub fn neg(&self) -> Fe {
        Fe::ZERO.sub(self)
    }

    pub fn mul(&self, o: &Fe) -> Fe {
        Fe(mont_mul(&self.0, &o.0))
    }

    /// `self^e` for a PUBLIC exponent.
    fn pow(&self, e: &Limbs) -> Fe {
        let mut r = Fe::ONE;
        for i in (0..256).rev() {
            r = r.mul(&r);
            if e[i / 32] >> (i % 32) & 1 == 1 {
                r = r.mul(self);
            }
        }
        r
    }

    /// The inverse; 0 for 0.
    pub fn invert(&self) -> Fe {
        // p - 2
        self.pow(&[0xfffffffd, 0xffffffff, 0xffffffff, 0, 0, 0, 1, 0xffffffff])
    }

    /// A square root and an all-ones mask, or some other value and 0 if there is none.
    pub fn sqrt(&self) -> (Fe, u32) {
        // (p + 1) / 4, as p = 3 mod 4
        let s = self.pow(&[0, 0, 0x40000000, 0, 0, 0x40000000, 0xc0000000, 0x3fffffff]);
        (s, s.mul(&s).eq_mask(self))
    }

    pub fn eq_mask(&self, o: &Fe) -> u32 {
        zero_mask(&self.sub(o).0)
    }

    pub fn select(mask: u32, a: &Fe, b: &Fe) -> Fe {
        Fe(select(mask, &a.0, &b.0))
    }
}

/// `a * b / 2^256 mod p` for `a * b < 2^256 * p`.
#[inline(never)]
fn mont_mul(a: &Limbs, b: &Limbs) -> Limbs {
    let mut t = [0u32; 10];
    for &ai in a {
        let mut c = 0u64;
        for j in 0..8 {
            c += t[j] as u64 + ai as u64 * b[j] as u64;
            t[j] = c as u32;
            c >>= 32;
        }
        c += t[8] as u64;
        t[8] = c as u32;
        t[9] = (c >> 32) as u32;
        // p = -1 mod 2^32, so the multiple of p that clears the low limb is t[0] itself.
        let m = t[0];
        let mut c = 0u64;
        for j in 0..8 {
            c += t[j] as u64 + m as u64 * P[j] as u64;
            if j > 0 {
                t[j - 1] = c as u32;
            }
            c >>= 32;
        }
        c += t[8] as u64;
        t[7] = c as u32;
        t[8] = t[9] + (c >> 32) as u32;
    }
    let mut r = [0u32; 8];
    r.copy_from_slice(&t[..8]);
    reduce_once(&r, t[8], &P)
}

// --- points ------------------------------------------------------------------

/// An affine point: coordinates as plain (not Montgomery) numbers below p. Never the point
/// at infinity.
#[derive(Clone, Copy)]
pub struct Point {
    pub x: Limbs,
    pub y: Limbs,
}

/// x^3 - 3x + b
fn curve_rhs(x: &Fe) -> Fe {
    let three = Fe::ONE.add(&Fe::ONE).add(&Fe::ONE);
    x.mul(x).sub(&three).mul(x).add(&Fe::B)
}

impl Point {
    /// Coordinates from the air: `None` unless both are below p and the point is on the curve.
    pub fn from_be(b: &[u8; 64]) -> Option<Point> {
        let mut c = [0u8; 32];
        c.copy_from_slice(&b[..32]);
        let x = from_be(&c);
        c.copy_from_slice(&b[32..]);
        let y = from_be(&c);
        if sub_limbs(&x, &P).1 == 0 || sub_limbs(&y, &P).1 == 0 {
            return None;
        }
        let fy = Fe::from_limbs(&y);
        (fy.mul(&fy).eq_mask(&curve_rhs(&Fe::from_limbs(&x))) != 0).then_some(Point { x, y })
    }

    pub fn to_be(&self) -> [u8; 64] {
        let mut o = [0u8; 64];
        o[..32].copy_from_slice(&to_be(&self.x));
        o[32..].copy_from_slice(&to_be(&self.y));
        o
    }

    pub fn neg(&self) -> Point {
        Point { x: self.x, y: Fe::from_limbs(&self.y).neg().to_limbs() }
    }

    /// `self + o`, by the complete formulas of Renes, Costello and Batina (2016, algorithm 4):
    /// one sequence of operations for every pair of points, equal and opposite ones included.
    /// `None` if the sum is the point at infinity.
    pub fn add(&self, o: &Point) -> Option<Point> {
        let (x1, y1) = (Fe::from_limbs(&self.x), Fe::from_limbs(&self.y));
        let (x2, y2) = (Fe::from_limbs(&o.x), Fe::from_limbs(&o.y));
        let triple = |v: &Fe| v.add(v).add(v);
        // Z1 = Z2 = 1 throughout.
        let t0 = x1.mul(&x2);
        let t1 = y1.mul(&y2);
        let t2 = Fe::ONE;
        let t3 = x1.add(&y1).mul(&x2.add(&y2)).sub(&t0.add(&t1));
        let t4 = y1.add(&y2);
        let xz = x1.add(&x2);
        let z3 = Fe::B.mul(&t2);
        let x3 = triple(&xz.sub(&z3));
        let z3 = t1.sub(&x3);
        let x3 = t1.add(&x3);
        let y3 = Fe::B.mul(&xz);
        let t2 = triple(&t2);
        let y3 = triple(&y3.sub(&t2).sub(&t0));
        let t0 = triple(&t0).sub(&t2);
        let t1 = t4.mul(&y3);
        let t2 = t0.mul(&y3);
        let y3 = x3.mul(&z3).add(&t2);
        let x3 = t3.mul(&x3).sub(&t1);
        let z3 = t4.mul(&z3).add(&t3.mul(&t0));
        let zi = z3.invert();
        if zi.eq_mask(&Fe::ZERO) != 0 {
            return None;
        }
        Some(Point { x: x3.mul(&zi).to_limbs(), y: y3.mul(&zi).to_limbs() })
    }
}

/// Hunting and pecking, one try: whether `x` (256 bits from the KDF) is the x of a point, as
/// a mask. A value at or above p is a miss.
pub fn is_x(x: &Limbs) -> u32 {
    let below_p = sub_limbs(x, &P).1.wrapping_neg();
    curve_rhs(&Fe::from_limbs(x)).sqrt().1 & below_p
}

/// The point with this `x` (one [`is_x`] accepted) whose y has the parity of `odd`.
pub fn lift_x(x: &Limbs, odd: u32) -> Point {
    let y = curve_rhs(&Fe::from_limbs(x)).sqrt().0;
    let (y, n) = (y.to_limbs(), y.neg().to_limbs());
    let flip = ((y[0] ^ odd) & 1).wrapping_neg();
    Point { x: *x, y: select(flip, &n, &y) }
}

/// The simplified SWU map (IEEE 802.11-2020, 12.4.4.2.3, Z = -10): any field element to a point.
pub fn sswu(u: &Fe) -> Point {
    let zu2 = u.mul(u).mul(&Fe(Z_MONT));
    let m = zu2.mul(&zu2).add(&zu2);
    let t = m.invert();
    // x1 = b / (z a) if m = 0, else (-b / a) (1 + 1 / m)
    let x1 = Fe::select(m.eq_mask(&Fe::ZERO), &Fe(B_OVER_ZA), &Fe(NEG_B_OVER_A).mul(&t.add(&Fe::ONE)));
    let x2 = zu2.mul(&x1);
    let (y1, sq) = curve_rhs(&x1).sqrt();
    let (y2, _) = curve_rhs(&x2).sqrt();
    let x = Fe::select(sq, &x1, &x2);
    let y = Fe::select(sq, &y1, &y2);
    let (yp, yn) = (y.to_limbs(), y.neg().to_limbs());
    let flip = ((yp[0] ^ u.to_limbs()[0]) & 1).wrapping_neg();
    Point { x: x.to_limbs(), y: select(flip, &yn, &yp) }
}

/// p, big-endian (hunting and pecking's KDF context).
pub const P_BE: [u8; 32] = [
    0xff, 0xff, 0xff, 0xff, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff, 0xff, 0xff, 0xff,
    0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
];
