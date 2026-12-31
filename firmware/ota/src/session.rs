//! The receive side of an update: one image streamed into the app slot in
//! order, stop-and-wait, resumable across a dropped connection or a power cut
//! (docs/design/ota.md "Transfer").
//!
//! Pure bookkeeping — the caller owns the flash. Each chunk is planned
//! ([`Session::plan`]: which sectors to erase, where to write), the caller does
//! the flash operations, then commits ([`Session::commit`]), which says when the
//! progress must be persisted. Progress is one number, the next byte wanted (as
//! in the swarm's page counter), so the resume record is the manifest plus an
//! offset.
//!
//! Power-loss rule: a sector is only ever written after it was erased in this
//! session, and the persisted offset only ever names bytes that were written
//! before it was persisted. Resuming restarts at the persisted offset rounded
//! down to a sector, re-erasing that sector, so a half-programmed sector can't
//! survive into the image. The final word is still the full read-back SHA-256
//! against the signed manifest.

use crate::image::{self, ImageError};
use crate::manifest::{self, Manifest, ENCODED_LEN, FLAG_LOADER};

pub const SECTOR: u32 = 4096;
/// Largest `ota_chunk.data`: one sector, and what fits the netstack's 6 KiB WS
/// receive buffer with the envelope.
pub const MAX_CHUNK: u32 = 4096;
/// The P4's chunk limit, as written (a compressed chunk's INFLATED size: "ota_deflate",
/// ota_chunk.inflated_len). On the wire a chunk stays at most MAX_CHUNK (ota_status
/// .max_chunk): its C6 front end's mbedTLS takes records of at most 6 KB (embedded's TLS
/// record buffer), and a client sends a chunk as one record; 8 KB plain chunks dropped
/// the connection (PixieLamp2, 2026-11-18).
pub const MAX_CHUNK_P4: u32 = 4 * MAX_CHUNK;

/// How far ahead the P4 erases: whole 64 KB blocks (the flash driver erases an aligned
/// block with one block-erase command, far quicker per byte than its 16 sectors), so most
/// chunks have no erase at all. Other chips erase only the sectors a chunk touches.
pub const ERASE_BLOCK_P4: u32 = 64 * 1024;

fn erase_granule_for_chip(chip: u16) -> u32 {
    if chip == image::CHIP_ESP32P4 {
        ERASE_BLOCK_P4
    } else {
        SECTOR
    }
}

/// The largest chunk a chip's receiver takes (ota_status.max_chunk advertises it).
pub fn max_chunk_for_chip(chip: u16) -> u32 {
    if chip == image::CHIP_ESP32P4 {
        MAX_CHUNK_P4
    } else {
        MAX_CHUNK
    }
}
/// Persist progress at most this often (NVS wear: ~32 writes per 2 MB image).
pub const PERSIST_EVERY: u32 = 64 * 1024;
/// The resume record: the manifest, then the offset (u32 LE).
pub const RESUME_LEN: usize = ENCODED_LEN + 4;

/// What the receiver checks an offer against.
#[derive(Clone, Copy, Debug)]
pub struct Target {
    /// Bytes in the app slot.
    pub slot_size: u32,
    /// `esp_chip_id_t` of this chip.
    pub chip: u16,
    /// Manifest version of the app in the slot (0 = unknown, e.g. USB-flashed:
    /// any version is accepted).
    pub installed_version: u32,
    /// The manifest board this receiver installs (`manifest::BOARD_*`).
    pub board: u8,
}

/// The manifest board a chip's receiver installs: the P4 takes P4 player images,
/// every other chip (the C6, the C3) C6-family app images.
pub fn board_for_chip(chip: u16) -> u8 {
    if chip == image::CHIP_ESP32P4 {
        manifest::BOARD_P4
    } else {
        manifest::BOARD_C6
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refusal {
    BadManifest,
    BadSignature,
    /// FLAG_LOADER images are reserved (no loader self-update yet).
    LoaderImage,
    /// Signed for another board (flags bits 24..31: a Splanc MAX or P4 image on a
    /// C6, a C6 image on a P4). They all share the keys, so the signature alone
    /// doesn't keep it out.
    WrongBoard,
    TooLarge,
    Downgrade,
    /// Older than this lamp takes, whatever the client allows (`manifest::version_floor`).
    SecurityFloor,
    /// A P4 firmware that can't talk to this lamp's C6 (`manifest::C6_FLASHER_FLOOR`).
    RadioLayout,
    NoSession,
    OutOfOrder { want: u32 },
    BadChunk,
    Overflow,
    Image(ImageError),
    Incomplete,
    VerifyFailed,
    Flash,
}

impl Refusal {
    /// The machine code carried in `ota_status.error`.
    pub fn code(&self) -> &'static str {
        match self {
            Refusal::BadManifest => "bad_manifest",
            Refusal::BadSignature => "bad_signature",
            Refusal::LoaderImage => "loader_image",
            Refusal::WrongBoard => "wrong_board",
            Refusal::TooLarge => "too_large",
            Refusal::Downgrade => "downgrade",
            Refusal::SecurityFloor => "security_floor",
            Refusal::RadioLayout => "radio_layout",
            Refusal::NoSession => "no_session",
            Refusal::OutOfOrder { .. } => "out_of_order",
            Refusal::BadChunk => "bad_chunk",
            Refusal::Overflow => "overflow",
            Refusal::Image(e) => e.code(),
            Refusal::Incomplete => "incomplete",
            Refusal::VerifyFailed => "verify_failed",
            Refusal::Flash => "flash_error",
        }
    }
}

/// A P4 lamp's package against the layout of its C6. `old_layout`: the C6 is known to have the
/// layout without the small flasher; not known counts as the new one. A firmware before 1.19.4
/// can't talk to the flasher, so a C6 update cut off later would leave the lamp without radio.
/// Holds whatever the client allows and whether or not the running image is proven.
pub fn check_c6_layout(m: &Manifest, old_layout: bool) -> Result<(), Refusal> {
    if !old_layout && m.version < manifest::C6_FLASHER_FLOOR {
        Err(Refusal::RadioLayout)
    } else {
        Ok(())
    }
}

/// Whether a package is too old for the floor in force (`manifest::version_floor`). For app and
/// loader images alike. Binding only once the signature over `m` was checked.
pub fn check_floor(m: &Manifest, floor: u32) -> Result<(), Refusal> {
    if m.version < floor {
        Err(Refusal::SecurityFloor)
    } else {
        Ok(())
    }
}

/// Check an offer before anything is touched: signature (checked by the caller,
/// passed in), the reserved loader flag, the board (`t.board`), size, and version
/// order. Shared by
/// the app (which checks before rebooting into the loader, so a bad manifest
/// costs no reboot) and the loader (which is authoritative).
pub fn check_offer(m: &Manifest, signature_ok: bool, t: &Target, allow_downgrade: bool) -> Result<(), Refusal> {
    if !signature_ok {
        return Err(Refusal::BadSignature);
    }
    if m.flags & FLAG_LOADER != 0 {
        return Err(Refusal::LoaderImage);
    }
    if manifest::board(m.flags) != t.board {
        return Err(Refusal::WrongBoard);
    }
    if m.size == 0 {
        return Err(Refusal::BadManifest);
    }
    if m.size > t.slot_size {
        return Err(Refusal::TooLarge);
    }
    if t.installed_version != 0 && m.version < t.installed_version && !allow_downgrade {
        return Err(Refusal::Downgrade);
    }
    Ok(())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Resume {
    pub manifest: Manifest,
    pub offset: u32,
}

impl Resume {
    pub fn encode(&self) -> [u8; RESUME_LEN] {
        let mut b = [0u8; RESUME_LEN];
        b[..ENCODED_LEN].copy_from_slice(&self.manifest.encode());
        b[ENCODED_LEN..].copy_from_slice(&self.offset.to_le_bytes());
        b
    }

    pub fn decode(b: &[u8]) -> Option<Resume> {
        if b.len() != RESUME_LEN {
            return None;
        }
        let manifest = Manifest::decode(&b[..ENCODED_LEN])?;
        let o = &b[ENCODED_LEN..];
        let offset = u32::from_le_bytes([o[0], o[1], o[2], o[3]]);
        (offset <= manifest.size).then_some(Resume { manifest, offset })
    }
}

/// Flash work for one chunk, in order: erase, then write.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Plan {
    /// Sector-aligned (offset, len) to erase first, if any.
    pub erase: Option<(u32, u32)>,
    pub write_at: u32,
    pub len: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Session {
    pub manifest: Manifest,
    next: u32,
    erased: u32,
    persisted: u32,
    max_chunk: u32,
    erase_granule: u32,
    slot_size: u32,
}

const fn align_down(x: u32) -> u32 {
    x / SECTOR * SECTOR
}

const fn align_up(x: u32) -> u32 {
    x.div_ceil(SECTOR) * SECTOR
}

impl Session {
    /// Start (or resume) receiving `m`. `resume` is the persisted record, if
    /// any: it's used only when it names this exact manifest.
    pub fn begin(
        m: Manifest,
        signature_ok: bool,
        t: &Target,
        allow_downgrade: bool,
        resume: Option<&Resume>,
    ) -> Result<Session, Refusal> {
        check_offer(&m, signature_ok, t, allow_downgrade)?;
        let next = match resume {
            Some(r) if r.manifest == m => {
                if r.offset >= m.size {
                    m.size
                } else {
                    align_down(r.offset)
                }
            }
            _ => 0,
        };
        Ok(Session {
            manifest: m,
            next,
            erased: align_down(next),
            persisted: next,
            max_chunk: max_chunk_for_chip(t.chip),
            erase_granule: erase_granule_for_chip(t.chip),
            slot_size: t.slot_size,
        })
    }

    /// The next byte wanted (= bytes received and durably written).
    pub fn offset(&self) -> u32 {
        self.next
    }

    pub fn size(&self) -> u32 {
        self.manifest.size
    }

    pub fn complete(&self) -> bool {
        self.next == self.manifest.size
    }

    /// The resume record for the current progress.
    pub fn resume(&self) -> Resume {
        Resume { manifest: self.manifest, offset: self.persisted }
    }

    /// Plan the flash work for a chunk at `offset`. `chip` is checked against
    /// the image header in the chunk at offset 0.
    pub fn plan(&self, offset: u32, data: &[u8], chip: u16) -> Result<Plan, Refusal> {
        if offset != self.next {
            return Err(Refusal::OutOfOrder { want: self.next });
        }
        let len = data.len() as u32;
        if len == 0 || len > self.max_chunk {
            return Err(Refusal::BadChunk);
        }
        let end = offset.checked_add(len).ok_or(Refusal::Overflow)?;
        if end > self.manifest.size {
            return Err(Refusal::Overflow);
        }
        if offset == 0 {
            image::check_header(data, chip).map_err(Refusal::Image)?;
        }
        // At least the sectors the chunk touches; on the P4 up to the block's end (never
        // past the slot).
        let g = self.erase_granule;
        let ahead = end.div_ceil(g).saturating_mul(g).min(align_down(self.slot_size.max(SECTOR)));
        let erase_end = align_up(end).max(ahead);
        let erase = (erase_end > self.erased).then(|| (self.erased, erase_end - self.erased));
        Ok(Plan { erase, write_at: offset, len })
    }

    /// The flash work for `p` succeeded. Returns the offset to persist now
    /// (every [`PERSIST_EVERY`] bytes, and at the end), if any.
    pub fn commit(&mut self, p: &Plan) -> Option<u32> {
        if let Some((s, l)) = p.erase {
            self.erased = s + l;
        }
        self.next = p.write_at + p.len;
        if self.next == self.manifest.size || self.next / PERSIST_EVERY > self.persisted / PERSIST_EVERY {
            self.persisted = self.next;
            return Some(self.next);
        }
        None
    }

    /// Ready to verify and install?
    pub fn finish(&self) -> Result<(), Refusal> {
        if self.complete() {
            Ok(())
        } else {
            Err(Refusal::Incomplete)
        }
    }
}
