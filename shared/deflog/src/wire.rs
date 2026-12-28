//! The record layout (firmware/player_app/deflog.h):
//!
//! ```text
//!   u8      len      the whole record's bytes, this one included (<= MAX_RECORD)
//!   u8      kind     KIND_FMT | KIND_TEXT
//!   uvarint t_ms     milliseconds since boot
//!   KIND_FMT:  uvarint fmt   the format string's offset in the read-only data
//!              args...       per conversion: '*' zigzag; d i zigzag; u x X o c p uvarint;
//!                            s uvarint h (h&1: offset h>>1, else h>>1 bytes inline);
//!                            f F e E g G a A 8 bytes (the double, little-endian)
//!   KIND_TEXT: bytes         raw text
//! ```
//!
//! Varints are LEB128 (protobuf's), at most 10 bytes.

pub const KIND_FMT: u8 = 0;
pub const KIND_TEXT: u8 = 1;
/// One record's most bytes.
pub const MAX_RECORD: usize = 192;

/// A cursor over a record's bytes. Every read fails (None) past the end.
pub struct Reader<'a> {
    pub b: &'a [u8],
    pub i: usize,
}

impl<'a> Reader<'a> {
    pub fn new(b: &'a [u8], i: usize) -> Self {
        Reader { b, i }
    }

    pub fn uv(&mut self) -> Option<u64> {
        let mut v: u64 = 0;
        let mut s = 0;
        while s < 64 {
            let x = *self.b.get(self.i)?;
            self.i += 1;
            v |= ((x & 0x7f) as u64) << s;
            if x & 0x80 == 0 {
                return Some(v);
            }
            s += 7;
        }
        None
    }

    pub fn sv(&mut self) -> Option<i64> {
        let u = self.uv()?;
        Some((u >> 1) as i64 ^ -((u & 1) as i64))
    }

    pub fn f64(&mut self) -> Option<f64> {
        let s = self.bytes(8)?;
        let mut le = [0u8; 8];
        le.copy_from_slice(s);
        Some(f64::from_le_bytes(le))
    }

    pub fn bytes(&mut self, n: usize) -> Option<&'a [u8]> {
        let end = self.i.checked_add(n)?;
        let s = self.b.get(self.i..end)?;
        self.i = end;
        Some(s)
    }
}

/// A record's header.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Head {
    pub kind: u8,
    pub t_ms: u64,
    /// Where the body starts.
    pub body: usize,
}

/// The header of `rec` (exactly one record: rec[0] == rec.len()), or None if malformed.
pub fn head(rec: &[u8]) -> Option<Head> {
    if rec.len() < 3 || rec[0] as usize != rec.len() {
        return None;
    }
    let kind = rec[1];
    if kind != KIND_FMT && kind != KIND_TEXT {
        return None;
    }
    let mut r = Reader::new(rec, 2);
    let t_ms = r.uv()?;
    Some(Head { kind, t_ms, body: r.i })
}

/// The format string offset of a KIND_FMT record (None for a text or malformed one).
pub fn fmt_offset(rec: &[u8]) -> Option<u64> {
    let h = head(rec)?;
    if h.kind != KIND_FMT {
        return None;
    }
    Reader::new(rec, h.body).uv()
}

/// The whole records in `data` (a page of them back to back), as `(start, len)`: stops at
/// the first that doesn't fit.
pub fn records(data: &[u8]) -> impl Iterator<Item = (usize, usize)> + '_ {
    let mut at = 0usize;
    core::iter::from_fn(move || {
        let n = *data.get(at)? as usize;
        if n < 3 || at + n > data.len() {
            return None;
        }
        let r = (at, n);
        at += n;
        Some(r)
    })
}
