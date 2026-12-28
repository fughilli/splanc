//! Rendering a record as C's printf would print it.
//!
//! Conversions: `d i u x X o c p s % f F e E g G a A`; flags `- + space # 0`; a width and a
//! precision, either may be `*` (taken from the record); length modifiers are parsed and
//! ignored (the record holds each value at its C type already). `%n`, `%lc`/`%ls` and
//! unknown conversions end the rendering ([`Error::BadConv`]): the encoder never defers
//! them. Floats: [`crate::float`]. `%p` prints `0x` and the hex value (`0x0` for null, as
//! newlib and macOS do; glibc prints `(nil)`).

use crate::float;
use crate::wire::{head, Reader, KIND_TEXT};

/// Where rendered bytes go. `pad` may be asked for any count: a bounded sink stops
/// writing when full (and counts what it dropped, if it reports a length).
pub trait Sink {
    fn put(&mut self, b: &[u8]);
    fn pad(&mut self, c: u8, n: usize);
}

/// A fixed buffer: `n` is the whole text's length, which may exceed the buffer (the text
/// is cut there), as snprintf's return value.
pub struct SliceSink<'a> {
    pub out: &'a mut [u8],
    pub n: usize,
}

impl<'a> SliceSink<'a> {
    pub fn new(out: &'a mut [u8]) -> Self {
        SliceSink { out, n: 0 }
    }
}

impl Sink for SliceSink<'_> {
    fn put(&mut self, b: &[u8]) {
        if self.n < self.out.len() {
            let k = b.len().min(self.out.len() - self.n);
            self.out[self.n..self.n + k].copy_from_slice(&b[..k]);
        }
        self.n = self.n.saturating_add(b.len());
    }
    fn pad(&mut self, c: u8, n: usize) {
        if self.n < self.out.len() {
            let k = n.min(self.out.len() - self.n);
            for x in &mut self.out[self.n..self.n + k] {
                *x = c;
            }
        }
        self.n = self.n.saturating_add(n);
    }
}

/// Counts bytes only.
pub(crate) struct Counter(pub usize);

impl Sink for Counter {
    fn put(&mut self, b: &[u8]) {
        self.0 = self.0.saturating_add(b.len());
    }
    fn pad(&mut self, _c: u8, n: usize) {
        self.0 = self.0.saturating_add(n);
    }
}

/// The image's strings by offset into its read-only data: the bytes up to the NUL (not
/// included), or None when unknown.
pub trait Strings {
    fn string(&self, off: u64) -> Option<&[u8]>;
}

/// A whole read-only data image: a string is the bytes from `off` to the next NUL (or the
/// end).
#[derive(Clone, Copy)]
pub struct Image<'a>(pub &'a [u8]);

impl<'a> Image<'a> {
    /// The string at `off`, borrowed from the image.
    pub fn at(self, off: u64) -> Option<&'a [u8]> {
        let off = usize::try_from(off).ok()?;
        if off >= self.0.len() {
            return None;
        }
        let s = &self.0[off..];
        Some(&s[..s.iter().position(|&c| c == 0).unwrap_or(s.len())])
    }
}

impl Strings for Image<'_> {
    fn string(&self, off: u64) -> Option<&[u8]> {
        self.at(off)
    }
}

/// Why a record didn't render (whole).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Error {
    /// The header is malformed (a length that isn't the record's, an unknown kind).
    BadRecord,
    /// A string the lookup doesn't have: the format (nothing rendered) or a `%s` argument.
    Missing(u64),
    /// The arguments end before the format does.
    Truncated,
    /// A conversion records don't carry (`%n`, `%ls`, an unknown one, a cut-off spec).
    BadConv,
}

pub(crate) const MINUS: u8 = 1;
pub(crate) const PLUS: u8 = 2;
pub(crate) const SPACE: u8 = 4;
pub(crate) const HASH: u8 = 8;
pub(crate) const ZERO: u8 = 16;

/// One conversion spec. `width`/`prec`: None absent, Some(-1) for `*`.
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct Spec {
    pub conv: u8,
    pub flags: u8,
    pub width: Option<i64>,
    pub prec: Option<i64>,
    pub wide: bool,
}

const STAR: i64 = -1;

/// The spec after a '%' at f[0..]: it and the bytes it took, or None (malformed or one
/// records don't carry).
pub(crate) fn parse_spec(f: &[u8]) -> Option<(Spec, usize)> {
    let at = |i: usize| f.get(i).copied().unwrap_or(0);
    let mut s = Spec::default();
    let mut i = 0;
    loop {
        match at(i) {
            b'-' => s.flags |= MINUS,
            b'+' => s.flags |= PLUS,
            b' ' => s.flags |= SPACE,
            b'#' => s.flags |= HASH,
            b'0' => s.flags |= ZERO,
            _ => break,
        }
        i += 1;
    }
    let num = |i: &mut usize| {
        let mut v: i64 = 0;
        while at(*i).is_ascii_digit() {
            v = (v * 10 + (at(*i) - b'0') as i64).min(i32::MAX as i64);
            *i += 1;
        }
        v
    };
    if at(i) == b'*' {
        s.width = Some(STAR);
        i += 1;
    } else if at(i).is_ascii_digit() {
        s.width = Some(num(&mut i));
    }
    if at(i) == b'.' {
        i += 1;
        if at(i) == b'*' {
            s.prec = Some(STAR);
            i += 1;
        } else {
            s.prec = Some(num(&mut i));
        }
    }
    match at(i) {
        b'h' | b'l' => {
            s.wide = at(i) == b'l';
            i += if at(i + 1) == at(i) { 2 } else { 1 };
        }
        b'z' | b'j' | b't' | b'L' => {
            s.wide = true;
            i += 1;
        }
        _ => {}
    }
    let c = at(i);
    match c {
        b'd' | b'i' | b'u' | b'x' | b'X' | b'o' | b'p' | b'%' | b'f' | b'F' | b'e' | b'E' | b'g'
        | b'G' | b'a' | b'A' => {}
        b'c' | b's' => {
            // %lc / %ls: wide characters (and %hc, %Ls...: no such thing).
            if i > 0 && matches!(f[i - 1], b'h' | b'l' | b'z' | b'j' | b't' | b'L') {
                return None;
            }
        }
        _ => return None,
    }
    s.conv = c;
    Some((s, i + 1))
}

/// `body` with its sign/prefix `pre`, padded to `width` per the flags (zero padding goes
/// between the prefix and the body).
pub(crate) fn emit(o: &mut dyn Sink, pre: &[u8], body: &dyn Fn(&mut dyn Sink), width: usize, flags: u8, zero_ok: bool) {
    let mut c = Counter(pre.len());
    body(&mut c);
    let pad = width.saturating_sub(c.0);
    if flags & MINUS != 0 {
        o.put(pre);
        body(o);
        o.pad(b' ', pad);
    } else if flags & ZERO != 0 && zero_ok {
        o.put(pre);
        o.pad(b'0', pad);
        body(o);
    } else {
        o.pad(b' ', pad);
        o.put(pre);
        body(o);
    }
}

pub(crate) fn fmt_int(o: &mut dyn Sink, conv: u8, flags: u8, width: usize, prec: Option<usize>, neg: bool, mag: u64) {
    let base: u64 = match conv {
        b'x' | b'X' | b'p' => 16,
        b'o' => 8,
        _ => 10,
    };
    let dig: &[u8; 16] = if conv == b'X' { b"0123456789ABCDEF" } else { b"0123456789abcdef" };
    let mut buf = [0u8; 22];
    let mut k = 0;
    let mut v = mag;
    while v != 0 {
        k += 1;
        buf[22 - k] = dig[(v % base) as usize];
        v /= base;
    }
    let digits = &buf[22 - k..];
    let want = prec.unwrap_or(1);
    let mut zeros = want.saturating_sub(k);
    if conv == b'o' && flags & HASH != 0 && zeros == 0 && (k == 0 || digits[0] != b'0') {
        zeros = 1;
    }
    let mut pre = [0u8; 2];
    let mut pn = 0;
    if conv == b'd' || conv == b'i' {
        if neg {
            pre[0] = b'-';
            pn = 1;
        } else if flags & PLUS != 0 {
            pre[0] = b'+';
            pn = 1;
        } else if flags & SPACE != 0 {
            pre[0] = b' ';
            pn = 1;
        }
    } else if conv == b'p' || (flags & HASH != 0 && mag != 0 && (conv == b'x' || conv == b'X')) {
        pre = [b'0', if conv == b'X' { b'X' } else { b'x' }];
        pn = 2;
    }
    emit(
        o,
        &pre[..pn],
        &|s: &mut dyn Sink| {
            s.pad(b'0', zeros);
            s.put(digits);
        },
        width,
        flags,
        prec.is_none(),
    );
}

fn put_hex(o: &mut dyn Sink, v: u64) {
    fmt_int(o, b'x', 0, 0, None, false, v);
}

/// Render `rec` (one whole record) into `o`: its t_ms. Strings come from `strings`. A `%s`
/// argument the lookup lacks shows as `<?str @off>` when `str_placeholder`, else it is
/// [`Error::Missing`]. On an error, `o` holds what rendered before it.
pub fn render(rec: &[u8], strings: &dyn Strings, o: &mut dyn Sink, str_placeholder: bool) -> Result<u64, Error> {
    let h = head(rec).ok_or(Error::BadRecord)?;
    if h.kind == KIND_TEXT {
        o.put(&rec[h.body..]);
        return Ok(h.t_ms);
    }
    let mut r = Reader::new(rec, h.body);
    let fo = r.uv().ok_or(Error::Truncated)?;
    let f = strings.string(fo).ok_or(Error::Missing(fo))?;
    let f = &f[..f.iter().position(|&c| c == 0).unwrap_or(f.len())];
    let mut i = 0;
    while i < f.len() {
        let lit_end = f[i..].iter().position(|&c| c == b'%').map_or(f.len(), |k| i + k);
        o.put(&f[i..lit_end]);
        if lit_end == f.len() {
            break;
        }
        let (s, used) = parse_spec(&f[lit_end + 1..]).ok_or(Error::BadConv)?;
        i = lit_end + 1 + used;
        if s.conv == b'%' {
            o.put(b"%");
            continue;
        }
        let mut flags = s.flags;
        let width = match s.width {
            Some(STAR) => {
                let w = r.sv().ok_or(Error::Truncated)? as i32 as i64;
                if w < 0 {
                    flags |= MINUS;
                }
                w.unsigned_abs() as usize
            }
            Some(w) => w as usize,
            None => 0,
        };
        let prec = match s.prec {
            Some(STAR) => {
                let p = r.sv().ok_or(Error::Truncated)? as i32;
                if p < 0 {
                    None
                } else {
                    Some(p as usize)
                }
            }
            Some(p) => Some(p as usize),
            None => None,
        };
        match s.conv {
            b'd' | b'i' => {
                let v = r.sv().ok_or(Error::Truncated)?;
                fmt_int(o, s.conv, flags, width, prec, v < 0, v.unsigned_abs());
            }
            b'u' | b'x' | b'X' | b'o' | b'p' => {
                let v = r.uv().ok_or(Error::Truncated)?;
                fmt_int(o, s.conv, flags, width, prec, false, v);
            }
            b'c' => {
                let c = [r.uv().ok_or(Error::Truncated)? as u8];
                emit(o, b"", &|k: &mut dyn Sink| k.put(&c), width, flags, false);
            }
            b's' => {
                let hd = r.uv().ok_or(Error::Truncated)?;
                let st: &[u8] = if hd & 1 != 0 {
                    match strings.string(hd >> 1) {
                        Some(st) => &st[..st.iter().position(|&c| c == 0).unwrap_or(st.len())],
                        None if str_placeholder => {
                            o.put(b"<?str @");
                            put_hex(o, hd >> 1);
                            o.put(b">");
                            continue;
                        }
                        None => return Err(Error::Missing(hd >> 1)),
                    }
                } else {
                    let k = usize::try_from(hd >> 1).map_err(|_| Error::Truncated)?;
                    r.bytes(k).ok_or(Error::Truncated)?
                };
                let st = match prec {
                    Some(p) if p < st.len() => &st[..p],
                    _ => st,
                };
                emit(o, b"", &|k: &mut dyn Sink| k.put(st), width, flags, false);
            }
            _ => {
                let x = r.f64().ok_or(Error::Truncated)?;
                float::fmt_float(o, s.conv, flags, width, prec, x);
            }
        }
    }
    Ok(h.t_ms)
}

/// The device's rendering (firmware/player_app/deflog.h `lm_deflog::render`): never fails,
/// says what went wrong in the text: `<?record>`, `<?fmt @off>`, `<?str @off>`, `<?args>`,
/// `<?conv>`.
pub fn render_text(rec: &[u8], strings: &dyn Strings, o: &mut dyn Sink) {
    match render(rec, strings, o, true) {
        Ok(_) => {}
        Err(Error::BadRecord) => o.put(b"<?record>\n"),
        Err(Error::Missing(off)) => {
            o.put(b"<?fmt @");
            put_hex(o, off);
            o.put(b">\n");
        }
        Err(Error::Truncated) => o.put(b"<?args>\n"),
        Err(Error::BadConv) => o.put(b"<?conv>"),
    }
}

/// A C lookup: the NUL-terminated string at `off` of the image, or null when unknown.
pub type CLookup = Option<unsafe extern "C" fn(ctx: *mut core::ffi::c_void, off: u32) -> *const core::ffi::c_char>;

struct CStrings {
    lk: CLookup,
    ctx: *mut core::ffi::c_void,
}

impl Strings for CStrings {
    fn string(&self, off: u64) -> Option<&[u8]> {
        let lk = self.lk?;
        let off = u32::try_from(off).ok()?;
        // SAFETY: the lookup returns null or a NUL-terminated string that outlives the
        // render (the image's read-only data).
        unsafe {
            let p = lk(self.ctx, off);
            if p.is_null() {
                None
            } else {
                Some(core::ffi::CStr::from_ptr(p).to_bytes())
            }
        }
    }
}

/// The device's C entry (firmware/player_app/deflog.h `lm_deflog::render`): [`render_text`]
/// of rec[0..n) into out[0..cap), strings by `lk`; the text's whole length, which may exceed
/// `cap` (it is cut there). Both C wrappers (deflog_ffi.rs, abi/) export it.
///
/// # Safety
/// `rec` holds `n` bytes, `out` `cap` (either may be null when its length is 0), and `lk`
/// returns null or a NUL-terminated string that outlives the call.
pub unsafe fn render_c(rec: *const u8, n: usize, lk: CLookup, ctx: *mut core::ffi::c_void, out: *mut u8, cap: usize) -> usize {
    let rec: &[u8] = if rec.is_null() || n == 0 { &[] } else { core::slice::from_raw_parts(rec, n) };
    let out: &mut [u8] = if out.is_null() || cap == 0 { &mut [] } else { core::slice::from_raw_parts_mut(out, cap) };
    let mut o = SliceSink::new(out);
    render_text(rec, &CStrings { lk, ctx }, &mut o);
    o.n
}
