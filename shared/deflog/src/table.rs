//! String tables: an image's read-only data (`_rodata_start`..`_rodata_end`) and its
//! build id, from the ELF or a `.logstrings` file (`MAGIC`, the build id's 12 bytes, the
//! data).

use std::fmt;
use std::vec::Vec;

use crate::crc::{crc32, BuildId, APP_DESC_BYTES};

pub const MAGIC: &[u8; 8] = b"LMLS1\0\0\0";

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum TableError {
    /// Neither an ELF nor a `.logstrings` file.
    NotATable,
    /// An ELF this can't read (not little-endian ELF32, sections out of the file).
    BadElf,
    /// No `_rodata_start` / `_rodata_end` symbols.
    NoRodata,
    /// A `.logstrings` whose size or CRC isn't its build id's.
    Corrupt,
}

impl fmt::Display for TableError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            TableError::NotATable => "not a string table",
            TableError::BadElf => "not a little-endian ELF32",
            TableError::NoRodata => "no _rodata_start/_rodata_end symbols",
            TableError::Corrupt => "corrupt",
        })
    }
}

impl std::error::Error for TableError {}

/// One image's read-only data.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Table {
    pub build: BuildId,
    pub data: Vec<u8>,
}

fn u16_at(b: &[u8], i: usize) -> Option<u16> {
    Some(u16::from_le_bytes(b.get(i..i + 2)?.try_into().ok()?))
}
fn u32_at(b: &[u8], i: usize) -> Option<u32> {
    Some(u32::from_le_bytes(b.get(i..i + 4)?.try_into().ok()?))
}
fn cstr(b: &[u8], i: usize) -> Option<&[u8]> {
    let s = b.get(i..)?;
    Some(&s[..s.iter().position(|&c| c == 0)?])
}

struct Section {
    typ: u32,
    flags: u32,
    addr: u32,
    off: u32,
    size: u32,
    link: u32,
}

const SHT_SYMTAB: u32 = 2;
const SHT_NOBITS: u32 = 8;
const SHF_ALLOC: u32 = 2;

fn sections(elf: &[u8]) -> Option<Vec<Section>> {
    let shoff = u32_at(elf, 0x20)? as usize;
    let shentsize = u16_at(elf, 0x2E)? as usize;
    let shnum = u16_at(elf, 0x30)? as usize;
    (0..shnum)
        .map(|i| {
            let at = shoff + i * shentsize;
            Some(Section {
                typ: u32_at(elf, at + 4)?,
                flags: u32_at(elf, at + 8)?,
                addr: u32_at(elf, at + 12)?,
                off: u32_at(elf, at + 16)?,
                size: u32_at(elf, at + 20)?,
                link: u32_at(elf, at + 24)?,
            })
        })
        .collect()
}

impl Table {
    pub fn new(base: u32, data: Vec<u8>) -> Table {
        Table { build: BuildId::of(base, &data), data }
    }

    /// The image's read-only data `[_rodata_start, _rodata_end)` as the device sees it.
    pub fn from_elf(elf: &[u8]) -> Result<Table, TableError> {
        if elf.len() < 0x34 || &elf[..4] != b"\x7fELF" || elf[4] != 1 || elf[5] != 1 {
            return Err(TableError::BadElf);
        }
        let secs = sections(elf).ok_or(TableError::BadElf)?;
        let (mut lo, mut hi) = (None, None);
        for s in secs.iter().filter(|s| s.typ == SHT_SYMTAB) {
            let strs = secs.get(s.link as usize).ok_or(TableError::BadElf)?;
            for k in 0..(s.size / 16) as usize {
                let at = s.off as usize + 16 * k;
                let name = u32_at(elf, at).ok_or(TableError::BadElf)?;
                let value = u32_at(elf, at + 4).ok_or(TableError::BadElf)?;
                match cstr(elf, strs.off as usize + name as usize) {
                    Some(b"_rodata_start") => lo = Some(value),
                    Some(b"_rodata_end") => hi = Some(value),
                    _ => {}
                }
            }
        }
        let (lo, hi) = match (lo, hi) {
            (Some(lo), Some(hi)) if hi >= lo => (lo, hi),
            _ => return Err(TableError::NoRodata),
        };
        let mut img = std::vec![0u8; (hi - lo) as usize];
        for s in &secs {
            if s.flags & SHF_ALLOC == 0 || s.size == 0 || s.typ == SHT_NOBITS {
                continue;
            }
            let end = s.addr as u64 + s.size as u64;
            let (a, b) = (lo.max(s.addr) as u64, (hi as u64).min(end));
            if a >= b {
                continue;
            }
            let src = elf
                .get((s.off as u64 + a - s.addr as u64) as usize..(s.off as u64 + b - s.addr as u64) as usize)
                .ok_or(TableError::BadElf)?;
            img[(a - lo as u64) as usize..(b - lo as u64) as usize].copy_from_slice(src);
        }
        Ok(Table::new(lo, img))
    }

    /// An ELF or a `.logstrings` file's bytes.
    pub fn parse(file: &[u8]) -> Result<Table, TableError> {
        if file.starts_with(b"\x7fELF") {
            return Table::from_elf(file);
        }
        if !file.starts_with(MAGIC) || file.len() < MAGIC.len() + 12 {
            return Err(TableError::NotATable);
        }
        let build = BuildId::from_bytes(&file[MAGIC.len()..MAGIC.len() + 12]).ok_or(TableError::NotATable)?;
        let data = &file[MAGIC.len() + 12..];
        let tail = if data.len() > APP_DESC_BYTES { &data[APP_DESC_BYTES..] } else { &[][..] };
        if data.len() != build.size as usize || crc32(tail, 0) != build.crc {
            return Err(TableError::Corrupt);
        }
        Ok(Table { build, data: data.to_vec() })
    }

    /// The `.logstrings` file.
    pub fn to_file(&self) -> Vec<u8> {
        let mut o = Vec::with_capacity(MAGIC.len() + 12 + self.data.len());
        o.extend_from_slice(MAGIC);
        o.extend_from_slice(&self.build.to_bytes());
        o.extend_from_slice(&self.data);
        o
    }

    /// The string at `off` (up to its NUL, or the data's end).
    pub fn string(&self, off: u64) -> Option<&[u8]> {
        crate::printf::Image(&self.data).at(off)
    }
}
