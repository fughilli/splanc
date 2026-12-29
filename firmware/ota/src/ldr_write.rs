//! The proven app writes a new update loader into the factory partition of a lamp in use
//! (#1989; the design agreed 2026-12-29). The rule that makes it safe: never both images at
//! risk at once. The app writes the loader only while it is proven itself; nothing writes the
//! app while the loader doesn't verify; and a write that stops leaves the app running, which
//! finishes it later.
//!
//! The image comes as a hash chain so that every block is checked BEFORE its sector is erased,
//! also where it is streamed from a phone (4 MB chips have no room to stage it):
//!
//! - record i = block i (4 KiB, the last one shorter) followed by h(i+1), 32 bytes;
//! - h(i) = SHA-256(record i), h(n) = 32 zero bytes after the last block;
//! - the signed manifest carries h(0) in its sha256 field, with [`FLAG_CHAIN`] set.
//!
//! So a writer needs 32 bytes of state: the hash the next record must have. A damaged or
//! wrong block is refused with its sector untouched; the write resumes from that block.
//! Before the loader counts as written, [`head_of`] recomputes h(0) from the flash, last
//! block first, and compares it with the manifest's.

use crate::manifest::{Manifest, FLAG_LOADER};
use crate::sha256::Sha256;

/// The manifest's sha256 is the head of a block chain (this module), not the image's hash.
pub const FLAG_CHAIN: u32 = 1 << 1;
/// One block: one flash sector.
pub const BLOCK: usize = 4096;
/// After the last block.
pub const END: [u8; 32] = [0; 32];

/// SHA-256 of one record: the block, then the next record's hash.
pub fn record_hash(block: &[u8], next: &[u8; 32]) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(block);
    h.update(next);
    h.finish()
}

/// Blocks in an image of `size` bytes.
pub fn blocks(size: u32) -> u32 {
    (size as usize).div_ceil(BLOCK) as u32
}

/// h(0) of an image read block by block, last block first (`read(i)` gives block i). The
/// signer computes the manifest's hash with it, and the app checks the written flash with it.
pub fn head_of<'a>(size: u32, mut read: impl FnMut(u32) -> &'a [u8]) -> [u8; 32] {
    let mut next = END;
    for i in (0..blocks(size)).rev() {
        next = record_hash(read(i), &next);
    }
    next
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refused {
    /// Not a chained loader image.
    NotALoader,
    /// The block doesn't hash to what the chain expects: its sector is left as it is.
    BadBlock,
    /// A block of the wrong length (all but the last are BLOCK long).
    BadLength,
    /// The last block must end the chain; any other must not.
    BadEnd,
    /// Past the image.
    Done,
}

/// Where a write stands. Kept in NVS after every block, so a cut resumes at `next_block`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Chain {
    pub version: u32,
    pub size: u32,
    /// The block to write next.
    pub next_block: u32,
    /// The hash its record must have.
    pub expect: [u8; 32],
}

impl Chain {
    /// A write of `m` from its first block. Its signature is the caller's to check first.
    pub fn start(m: &Manifest) -> Result<Chain, Refused> {
        if m.flags & FLAG_LOADER == 0 || m.flags & FLAG_CHAIN == 0 || m.size == 0 {
            return Err(Refused::NotALoader);
        }
        Ok(Chain { version: m.version, size: m.size, next_block: 0, expect: m.sha256 })
    }

    pub fn done(&self) -> bool {
        self.next_block >= blocks(self.size)
    }

    fn len_of(&self, i: u32) -> usize {
        let last = blocks(self.size) - 1;
        if i < last {
            BLOCK
        } else {
            self.size as usize - BLOCK * last as usize
        }
    }

    /// Check record `next_block` BEFORE its sector is erased. Ok: erase and write `block` at
    /// `next_block`, then [`Chain::written`]. Err: nothing may be written.
    pub fn check(&self, block: &[u8], next: &[u8; 32]) -> Result<(), Refused> {
        if self.done() {
            return Err(Refused::Done);
        }
        if block.len() != self.len_of(self.next_block) {
            return Err(Refused::BadLength);
        }
        let last = self.next_block + 1 == blocks(self.size);
        if last != (*next == END) {
            return Err(Refused::BadEnd);
        }
        if record_hash(block, next) != self.expect {
            return Err(Refused::BadBlock);
        }
        Ok(())
    }

    /// The checked block is in flash: on to the next.
    pub fn written(&mut self, next: &[u8; 32]) {
        self.next_block += 1;
        self.expect = *next;
    }
}

/// How the image reaches the lamp.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Link {
    Wifi,
    Bluetooth,
    /// Staged in the unused upper half of an 8 MB chip (written and checked there first).
    Staged,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Wait {
    /// A crash or a safe start in the last [`GOOD_STARTS`] starts, or this one isn't stable
    /// yet: a broken loader must not meet an app that can't stay up.
    NotProven,
    /// 4 MB: Wi-Fi only. Over Bluetooth the image took 731 s (a 12-minute window with no
    /// loader); over Wi-Fi it was written in 21.6 s.
    WifiOnly,
}

/// Starts in a row with no crash and no safe start before a write may begin.
pub const GOOD_STARTS: u8 = 3;

/// May a write start (or resume) now? `good_starts`: starts in a row without a crash or a
/// safe start, this one included; `stable`: this start has been up long enough
/// (safe_start_core.h kStableMs). A resume over a staged copy at boot has passed this
/// already when it began, so the boot-time finish doesn't wait for it.
pub fn may_write(good_starts: u8, stable: bool, link: Link, big_flash: bool) -> Result<(), Wait> {
    if good_starts < GOOD_STARTS || !stable {
        return Err(Wait::NotProven);
    }
    if !big_flash && link != Link::Wifi {
        return Err(Wait::WifiOnly);
    }
    Ok(())
}

/// An app update may be installed only while the loader in place verifies: the app slot is
/// never written while there is no loader to fall back on. A loader write is the way out of
/// that state (with any signed loader at or above the floor, retried without limit).
pub fn app_update_allowed(loader_verifies: bool) -> bool {
    loader_verifies
}

/// A loader image this app may write: any signed loader at or above `floor` (a different
/// version than one that failed is fine). The signature and board are the caller's checks.
pub fn loader_acceptable(m: &Manifest, floor: u32) -> bool {
    m.flags & FLAG_LOADER != 0 && m.flags & FLAG_CHAIN != 0 && m.version >= floor
}
