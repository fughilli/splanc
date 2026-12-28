//! Records on a serial console: each is a frame, `FRAME_START`, the record, its CRC-8.
//! Everything else on the port is text (the ROM, direct Serial writes, a panic dump).

use crate::crc::crc8;

pub const FRAME_START: u8 = 0x02;

/// What the bytes at the head of a stream buffer are.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Scan {
    /// `n` bytes of text (up to the next frame start, or all of it).
    Text(usize),
    /// A frame starts here but hasn't all arrived.
    Partial,
    /// A frame start that isn't one (a length below a record's least, or a CRC that
    /// doesn't match: another writer split it): the byte is text.
    Bad,
    /// A whole frame of `n` bytes; the record is `buf[1..n - 1]`.
    Frame(usize),
}

/// Classify the head of `buf` (non-empty).
pub fn scan(buf: &[u8]) -> Scan {
    match buf.iter().position(|&b| b == FRAME_START) {
        None => return Scan::Text(buf.len()),
        Some(i) if i > 0 => return Scan::Text(i),
        _ => {}
    }
    let Some(&n) = buf.get(1) else { return Scan::Partial };
    let n = n as usize;
    if n < 3 {
        return Scan::Bad;
    }
    if buf.len() < n + 2 {
        return Scan::Partial;
    }
    if crc8(&buf[1..1 + n]) != buf[1 + n] {
        return Scan::Bad;
    }
    Scan::Frame(n + 2)
}
