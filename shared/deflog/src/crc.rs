//! CRC-8 of a serial frame's record, CRC-32 of an image's read-only data, the build id.

/// CRC-8, polynomial 0x07, init 0: a frame's check byte.
pub fn crc8(p: &[u8]) -> u8 {
    let mut c: u8 = 0;
    for &x in p {
        c ^= x;
        for _ in 0..8 {
            c = if c & 0x80 != 0 { (c << 1) ^ 0x07 } else { c << 1 };
        }
    }
    c
}

const fn crc32_table() -> [u32; 256] {
    let mut t = [0u32; 256];
    let mut i = 0;
    while i < 256 {
        let mut c = i as u32;
        let mut k = 0;
        while k < 8 {
            c = (c >> 1) ^ (0xEDB8_8320 & (0u32.wrapping_sub(c & 1)));
            k += 1;
        }
        t[i] = c;
        i += 1;
    }
    t
}
static CRC32: [u32; 256] = crc32_table();

/// CRC-32 (IEEE, zlib's `crc32(crc, p)`): continue from `crc` (0 to start).
pub fn crc32(p: &[u8], crc: u32) -> u32 {
    let mut c = !crc;
    for &x in p {
        c = CRC32[((c ^ x as u32) & 0xff) as usize] ^ (c >> 8);
    }
    !c
}

/// The app descriptor heading the read-only data: left out of the build id's CRC (the
/// image tool patches the ELF's SHA-256 into it after the link).
pub const APP_DESC_BYTES: usize = 256;

/// Which strings a record's offsets name: the read-only data's address, its size and the
/// CRC-32 of its bytes after the app descriptor. 12 bytes on the wire (three u32 LE).
/// Its text form is `base:size:crc` (`%08x:%u:%08x`), as the board's `[log] build=` line.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, Default)]
pub struct BuildId {
    pub base: u32,
    pub size: u32,
    pub crc: u32,
}

impl BuildId {
    /// The build id of read-only data `data` mapped at `base`.
    pub fn of(base: u32, data: &[u8]) -> BuildId {
        let tail = if data.len() > APP_DESC_BYTES { &data[APP_DESC_BYTES..] } else { &[][..] };
        BuildId { base, size: data.len() as u32, crc: crc32(tail, 0) }
    }

    pub fn to_bytes(&self) -> [u8; 12] {
        let mut o = [0u8; 12];
        o[0..4].copy_from_slice(&self.base.to_le_bytes());
        o[4..8].copy_from_slice(&self.size.to_le_bytes());
        o[8..12].copy_from_slice(&self.crc.to_le_bytes());
        o
    }

    pub fn from_bytes(b: &[u8]) -> Option<BuildId> {
        if b.len() != 12 {
            return None;
        }
        let w = |i: usize| u32::from_le_bytes([b[i], b[i + 1], b[i + 2], b[i + 3]]);
        Some(BuildId { base: w(0), size: w(4), crc: w(8) })
    }

    /// `base:size:crc` (8 hex digits, decimal, 8 hex digits) at the start of `s`, and the
    /// bytes it took.
    pub fn parse_prefix(s: &[u8]) -> Option<(BuildId, usize)> {
        fn hex8(s: &[u8]) -> Option<u32> {
            if s.len() < 8 {
                return None;
            }
            let mut v = 0u32;
            for &c in &s[..8] {
                v = (v << 4)
                    | match c {
                        b'0'..=b'9' => c - b'0',
                        b'a'..=b'f' => c - b'a' + 10,
                        _ => return None,
                    } as u32;
            }
            Some(v)
        }
        let base = hex8(s)?;
        if s.get(8) != Some(&b':') {
            return None;
        }
        let mut i = 9;
        let mut size: u64 = 0;
        while i < s.len() && s[i].is_ascii_digit() {
            size = size.saturating_mul(10).saturating_add((s[i] - b'0') as u64);
            i += 1;
        }
        if i == 9 || size > u32::MAX as u64 || s.get(i) != Some(&b':') {
            return None;
        }
        let crc = hex8(&s[i + 1..])?;
        Some((BuildId { base, size: size as u32, crc }, i + 9))
    }
}

impl core::fmt::Display for BuildId {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        write!(f, "{:08x}:{}:{:08x}", self.base, self.size, self.crc)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crcs() {
        assert_eq!(crc32(b"123456789", 0), 0xCBF4_3926);
        assert_eq!(crc32(b"6789", crc32(b"12345", 0)), 0xCBF4_3926);
        assert_eq!(crc8(b"123456789"), 0xF4);
    }

    #[test]
    fn build_id_text() {
        let (b, n) = BuildId::parse_prefix(b"421f0020:252740:4dea8d8c (records)").unwrap();
        assert_eq!(b, BuildId { base: 0x421f0020, size: 252740, crc: 0x4dea8d8c });
        assert_eq!(n, 24);
        assert_eq!(BuildId::from_bytes(&b.to_bytes()), Some(b));
        assert!(BuildId::parse_prefix(b"421f0020:x:4dea8d8c").is_none());
    }
}
