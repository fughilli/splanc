//! `%f %F %e %E %g %G %a %A` exactly as C's printf prints them.
//!
//! A finite double is m * 2^e exactly, so its decimal expansion is finite: m * 2^e when
//! e >= 0, else m * 5^-e with the point -e digits from the right. [`Dec`] holds that
//! expansion (base 10^4 limbs on the stack, 767 digits at most), and every conversion
//! rounds it at a decimal place by looking at the digits themselves: up when the rest is
//! more than half a unit, half-even on an exact tie — what glibc, newlib and macOS do in
//! the default rounding mode. No double arithmetic is involved, so there is no double
//! rounding (0.125 as `%.2f` is "0.12", 0.95 as `%.1f` is "0.9", 2.5 as `%.0f` is "2").
//!
//! `%a` follows glibc: a normal number leads with 1, a subnormal with 0 (exponent -1022),
//! a precision rounds half-even and a carry bumps the leading digit (`%.0a` of 1.5 is
//! "0x2p+0").

use crate::printf::{emit, Sink, HASH, PLUS, SPACE};

/// Base 10^4 limbs: 9999 * 5^8 + carry fits a u32, and 192 limbs hold 2^53 * 5^1074.
const LIMBS: usize = 194;
const POW10: [u16; 4] = [1, 10, 100, 1000];

/// The exact decimal expansion of a finite double >= 0: `l` (little-endian base 10^4
/// limbs, `n` of them) / 10^point, with `nd` significant digits.
struct Dec {
    l: [u16; LIMBS],
    n: usize,
    nd: i64,
    point: i64,
}

impl Dec {
    fn new(x: f64) -> Dec {
        let bits = x.to_bits();
        let ex = ((bits >> 52) & 0x7ff) as i64;
        let fr = bits & ((1u64 << 52) - 1);
        let (mut m, mut e2) = if ex == 0 { (fr, -1074i64) } else { (fr | (1u64 << 52), ex - 1075) };
        let mut d = Dec { l: [0; LIMBS], n: 1, nd: 1, point: 0 };
        if m == 0 {
            return d;
        }
        let tz = m.trailing_zeros();
        m >>= tz;
        e2 += tz as i64;
        let mut n = 0;
        // m < 2^53: split it so the digit loop runs on u32s.
        let (hi, lo) = ((m / 100_000_000) as u32, (m % 100_000_000) as u32);
        for v in [lo % 10000, lo / 10000, hi % 10000, (hi / 10000) % 10000, hi / 100_000_000] {
            d.l[n] = v as u16;
            n += 1;
        }
        d.n = n;
        while d.n > 1 && d.l[d.n - 1] == 0 {
            d.n -= 1;
        }
        let mut k = e2.unsigned_abs() as u32;
        while k > 0 {
            if e2 > 0 {
                let s = k.min(18);
                d.mul(1 << s);
                k -= s;
            } else {
                let s = k.min(8);
                d.mul(5u32.pow(s));
                k -= s;
            }
        }
        if e2 < 0 {
            d.point = -e2;
        }
        let top = d.l[d.n - 1];
        d.nd = (d.n as i64 - 1) * 4 + if top >= 1000 { 4 } else if top >= 100 { 3 } else if top >= 10 { 2 } else { 1 };
        d
    }

    fn mul(&mut self, f: u32) {
        let mut c: u32 = 0;
        for x in &mut self.l[..self.n] {
            let v = *x as u32 * f + c;
            *x = (v % 10000) as u16;
            c = v / 10000;
        }
        while c != 0 {
            self.l[self.n] = (c % 10000) as u16;
            c /= 10000;
            self.n += 1;
        }
    }

    /// The decimal exponent of the leading digit (0 for zero).
    fn exp(&self) -> i64 {
        self.nd - 1 - self.point
    }

    /// The digit of weight 10^w.
    fn digit(&self, w: i64) -> u8 {
        let i = w + self.point;
        if i < 0 || i >= self.nd {
            return 0;
        }
        let i = i as usize;
        ((self.l[i / 4] / POW10[i % 4]) % 10) as u8
    }

    /// Whether any digit of weight below 10^w is nonzero.
    fn nonzero_below(&self, w: i64) -> bool {
        let j = (w + self.point).min(self.nd);
        if j <= 0 {
            return false;
        }
        let j = j as usize;
        self.l[..j / 4].iter().any(|&x| x != 0) || (j % 4 != 0 && self.l[j / 4] % POW10[j % 4] != 0)
    }
}

/// A [`Dec`] rounded to a multiple of 10^q, half-even.
struct Round<'a> {
    d: &'a Dec,
    q: i64,
    up: bool,
    /// Rounding up: the digit that takes the carry (the ones between it and q become 0).
    w0: i64,
}

impl<'a> Round<'a> {
    fn new(d: &'a Dec, q: i64) -> Self {
        let next = d.digit(q - 1);
        let up = next > 5 || (next == 5 && (d.nonzero_below(q - 1) || d.digit(q) & 1 == 1));
        let mut w0 = q;
        if up {
            while d.digit(w0) == 9 {
                w0 += 1;
            }
        }
        Round { d, q, up, w0 }
    }

    fn digit(&self, w: i64) -> u8 {
        if w < self.q {
            0
        } else if !self.up || w > self.w0 {
            self.d.digit(w)
        } else if w == self.w0 {
            self.d.digit(w) + 1
        } else {
            0
        }
    }

    /// The leading digit's weight after rounding (a carry may add one).
    fn top(&self) -> i64 {
        let e = self.d.exp();
        if self.up && self.w0 > e {
            self.w0
        } else {
            e
        }
    }

    /// No digit below this weight is nonzero.
    fn low(&self) -> i64 {
        if self.up {
            self.w0
        } else {
            self.q.max(-self.d.point)
        }
    }

    /// Digits of weights hi down to lo (hi >= lo - 1), the zeros below `low()` as padding;
    /// with `strip`, none of the trailing zeros. The count written.
    fn put_digits(&self, o: &mut dyn Sink, hi: i64, lo: i64, strip: bool) -> i64 {
        if hi < lo {
            return 0;
        }
        let nz = self.low().max(lo); // digits below nz (down to lo) are zeros
        let mut end = lo;
        if strip {
            end = hi + 1;
            let mut w = nz;
            while w <= hi {
                if self.digit(w) != 0 {
                    end = w;
                    break;
                }
                w += 1;
            }
        }
        let mut w = hi;
        while w >= nz.max(end) {
            o.put(&[b'0' + self.digit(w)]);
            w -= 1;
        }
        let zeros = (w - end + 1).max(0);
        o.pad(b'0', zeros as usize);
        hi - end + 1
    }
}

/// %f of d at precision p.
fn fixed(o: &mut dyn Sink, d: &Dec, p: i64, hash: bool, strip: bool) {
    let r = Round::new(d, -p);
    let top = r.top().max(0);
    for w in (0..=top).rev() {
        o.put(&[b'0' + r.digit(w)]);
    }
    // The fraction: is there one to show?
    let mut c = crate::printf::Counter(0);
    let n = r.put_digits(&mut c, -1, -p, strip);
    if n > 0 || hash {
        o.put(b".");
    }
    r.put_digits(o, -1, -p, strip);
}

/// %e of d at precision p.
fn expo(o: &mut dyn Sink, d: &Dec, p: i64, hash: bool, strip: bool, upper: bool) {
    let r = Round::new(d, d.exp() - p);
    let top = r.top();
    o.put(&[b'0' + r.digit(top)]);
    let mut c = crate::printf::Counter(0);
    let n = r.put_digits(&mut c, top - 1, top - p, strip);
    if n > 0 || hash {
        o.put(b".");
    }
    r.put_digits(o, top - 1, top - p, strip);
    o.put(if upper { b"E" } else { b"e" });
    o.put(if top < 0 { b"-" } else { b"+" });
    let a = top.unsigned_abs();
    if a >= 100 {
        o.put(&[b'0' + (a / 100) as u8]);
    }
    o.put(&[b'0' + ((a / 10) % 10) as u8, b'0' + (a % 10) as u8]);
}

fn hexfloat(o: &mut dyn Sink, upper: bool, hash: bool, prec: Option<usize>, x: f64) {
    let bits = x.to_bits();
    let ex = ((bits >> 52) & 0x7ff) as i64;
    let mant = bits & ((1u64 << 52) - 1);
    let (mut lead, mut keep, exp) = if x == 0.0 {
        (0u64, 0u64, 0i64)
    } else if ex == 0 {
        (0, mant, -1022)
    } else {
        (1, mant, ex - 1023)
    };
    // nd fraction digits of which `kept` are the mantissa's (the rest zeros).
    let (nd, kept) = match prec {
        None => {
            let nd = if keep == 0 { 0 } else { 13 - (keep.trailing_zeros() / 4) as usize };
            keep >>= 4 * (13 - nd);
            (nd, nd)
        }
        Some(p) if p < 13 => {
            let shift = 4 * (13 - p as u32);
            let rem = keep & ((1u64 << shift) - 1);
            let half = 1u64 << (shift - 1);
            keep >>= shift;
            let last_odd = if p > 0 { keep & 1 == 1 } else { lead & 1 == 1 };
            if rem > half || (rem == half && last_odd) {
                keep += 1;
                if p == 0 || keep >> (4 * p) != 0 {
                    keep &= (1u64 << (4 * p)) - 1;
                    lead += 1;
                }
            }
            (p, p)
        }
        Some(p) => (p, 13),
    };
    let dig: &[u8; 16] = if upper { b"0123456789ABCDEF" } else { b"0123456789abcdef" };
    o.put(&[dig[lead as usize]]);
    if nd > 0 || hash {
        o.put(b".");
    }
    for i in (0..kept).rev() {
        o.put(&[dig[((keep >> (4 * i)) & 0xf) as usize]]);
    }
    o.pad(b'0', nd - kept);
    o.put(if upper { b"P" } else { b"p" });
    o.put(if exp < 0 { b"-" } else { b"+" });
    let mut buf = [0u8; 4];
    let mut k = 0;
    let mut a = exp.unsigned_abs();
    loop {
        k += 1;
        buf[4 - k] = b'0' + (a % 10) as u8;
        a /= 10;
        if a == 0 {
            break;
        }
    }
    o.put(&buf[4 - k..]);
}

pub(crate) fn fmt_float(o: &mut dyn Sink, conv: u8, flags: u8, width: usize, prec: Option<usize>, x: f64) {
    let upper = matches!(conv, b'F' | b'E' | b'G' | b'A');
    // A player's encoder defers only %f (deflog.h kOnlyF): the others are left out of its
    // image (constants, so that the arms below fold away).
    const ALL: bool = cfg!(feature = "std");
    let lc = conv | 0x20;
    let mut pre = [0u8; 3];
    let mut pn = 0;
    if x.is_sign_negative() {
        pre[0] = b'-';
        pn = 1;
    } else if flags & PLUS != 0 {
        pre[0] = b'+';
        pn = 1;
    } else if flags & SPACE != 0 {
        pre[0] = b' ';
        pn = 1;
    }
    let hash = flags & HASH != 0;
    if !x.is_finite() {
        let t: &[u8] = match (x.is_nan(), upper) {
            (true, false) => b"nan",
            (true, true) => b"NAN",
            (false, false) => b"inf",
            (false, true) => b"INF",
        };
        emit(o, &pre[..pn], &|s: &mut dyn Sink| s.put(t), width, flags, false);
        return;
    }
    let x = x.abs();
    if ALL && lc == b'a' {
        pre[pn] = b'0';
        pre[pn + 1] = if upper { b'X' } else { b'x' };
        pn += 2;
        emit(o, &pre[..pn], &|s: &mut dyn Sink| hexfloat(s, upper, hash, prec, x), width, flags, true);
        return;
    }
    // Precisions past what any double needs are zeros: bound the work (the sink bounds
    // the output) without changing the text.
    let p = prec.unwrap_or(6).min(i32::MAX as usize) as i64;
    let d = Dec::new(x);
    let body = |s: &mut dyn Sink| match lc {
        _ if !ALL => fixed(s, &d, p, hash, false),
        b'f' => fixed(s, &d, p, hash, false),
        b'e' => expo(s, &d, p, hash, false, upper),
        _ => {
            let pp = if p == 0 { 1 } else { p };
            let xx = if x == 0.0 { 0 } else { Round::new(&d, d.exp() - (pp - 1)).top() };
            if pp > xx && xx >= -4 {
                fixed(s, &d, pp - 1 - xx, hash, !hash)
            } else {
                expo(s, &d, pp - 1, hash, !hash, upper)
            }
        }
    };
    emit(o, &pre[..pn], &body, width, flags, true);
}
