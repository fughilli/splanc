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
/// A loader published before, which has run in the field (the return package: the previous
/// release's loader). Signed like every flag. It counts only while the loader in place is
/// unproven, half written or failed ([`published_counts`]): then it needs no marker, and once
/// it reads back whole its record is dropped (no visit could prove it: it has no marker). A
/// proven loader ignores it. Unknown or absent: not set; no other check is skipped.
pub const FLAG_PUBLISHED: u32 = 1 << 2;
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
    head_of_by(size, |i, h| h.update(read(i)))
}

/// [`head_of`] where `feed(i, h)` puts block i into `h` itself (from flash, piece by piece).
pub fn head_of_by(size: u32, mut feed: impl FnMut(u32, &mut Sha256)) -> [u8; 32] {
    let mut next = END;
    for i in (0..blocks(size)).rev() {
        let mut h = Sha256::new();
        feed(i, &mut h);
        h.update(&next);
        next = h.finish();
    }
    next
}

/// [`head_of_by`] a few blocks at a time (the chain runs from the last block back), so the app
/// can read a whole loader between other work: `step` feeds up to `n` more blocks; done when
/// it returns the head.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct HeadWalk {
    pub size: u32,
    /// Blocks still to feed (the next one fed is `left - 1`).
    pub left: u32,
    pub next: [u8; 32],
}

impl HeadWalk {
    pub fn new(size: u32) -> Self {
        HeadWalk { size, left: blocks(size), next: END }
    }
    /// Up to `n` more blocks; `Some(head)` once every block is in.
    pub fn step(&mut self, n: u32, mut feed: impl FnMut(u32, &mut Sha256)) -> Option<[u8; 32]> {
        for _ in 0..n {
            if self.left == 0 {
                break;
            }
            self.left -= 1;
            let mut h = Sha256::new();
            feed(self.left, &mut h);
            h.update(&self.next);
            self.next = h.finish();
        }
        (self.left == 0).then_some(self.next)
    }
}

/// Length of block `i` in an image of `size` bytes.
pub fn block_len(size: u32, i: u32) -> usize {
    (size as usize - i as usize * BLOCK).min(BLOCK)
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
    m.flags & FLAG_LOADER != 0
        && m.flags & FLAG_CHAIN != 0
        && crate::manifest::board(m.flags) == crate::manifest::BOARD_C6
        && m.version >= floor
}

/// Where the loader stands, kept with the write record. `ldr_ok` (the app may hand over and
/// may update itself) is [`Stage::Proven`] only: a loader that verifies has not yet shown it
/// starts on this board.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stage {
    /// Sectors being written: the factory partition may be torn. Resume at `chain.next_block`.
    Writing,
    /// Every block in and h(0) recomputed from the flash: verifies, not yet started here.
    Written,
    /// The new loader started on this board and reported back (its first visit).
    Proven,
}

/// The write record (NVS on the device). `head` names the loader being written: a different
/// head never resumes this record.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Record {
    pub head: [u8; 32],
    pub chain: Chain,
    pub stage: Stage,
    /// Begun as a published loader while the one in place was not proven ([`FLAG_PUBLISHED`]).
    pub published: bool,
}

/// The record's store. `put` must be durable when it returns Ok (NVS: set + commit).
pub trait Store {
    fn put(&mut self, r: &Record) -> Result<(), ()>;
    fn get(&self) -> Option<Record>;
}

/// The factory partition, one sector per block.
pub trait Sectors {
    /// Erase sector `i` and write `block` into it.
    fn write(&mut self, i: u32, block: &[u8]) -> Result<(), ()>;
    /// Put the first `len` bytes of sector `i` into `h`.
    fn hash(&mut self, i: u32, len: usize, h: &mut Sha256) -> Result<(), ()>;
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stop {
    Refused(Refused),
    /// The record could not be written (or read back): nothing more is erased. At the start,
    /// nothing was erased at all; later, the record on store lags the flash by at most one
    /// block, which is rewritten from that record (the same bytes, checked again).
    NoRecord,
    /// After the last block the flash doesn't hash to the manifest's head: start again.
    NotVerified,
    /// The flash refused an erase, write or read: nothing more this session (resumable).
    Flash,
}

/// One write session over a store and the factory sectors.
pub struct Session {
    pub rec: Record,
}

impl Session {
    /// Begin, or resume, writing the loader `m` (signature, board and floor checked by the
    /// caller). Same head as the stored record: resume where it stands. Any other: a new
    /// record from block 0, put and read back before any sector is touched.
    pub fn begin(m: &Manifest, store: &mut impl Store) -> Result<Session, Stop> {
        Session::begin_as(m, false, store)
    }

    /// [`Session::begin`], `published`: [`published_counts`] for this offer. A record of the
    /// same loader begun the other way starts again (its record would say the wrong thing).
    pub fn begin_as(m: &Manifest, published: bool, store: &mut impl Store) -> Result<Session, Stop> {
        let chain = Chain::start(m).map_err(Stop::Refused)?;
        if let Some(r) = store.get() {
            if r.head == m.sha256 && r.chain.size == m.size && r.chain.version == m.version && r.published == published
            {
                return Ok(Session { rec: r });
            }
        }
        let rec = Record { head: m.sha256, chain, stage: Stage::Writing, published };
        store.put(&rec).map_err(|_| Stop::NoRecord)?;
        if store.get() != Some(rec) {
            return Err(Stop::NoRecord);
        }
        Ok(Session { rec })
    }

    /// One record of the stream: checked, then its sector erased and written, then the
    /// store updated. Returns true after the last block, once the flash verifies.
    pub fn block(
        &mut self,
        block: &[u8],
        next: &[u8; 32],
        store: &mut impl Store,
        flash: &mut impl Sectors,
    ) -> Result<bool, Stop> {
        if self.rec.stage != Stage::Writing {
            return Err(Stop::Refused(Refused::Done));
        }
        self.rec.chain.check(block, next).map_err(Stop::Refused)?;
        flash.write(self.rec.chain.next_block, block).map_err(|_| Stop::Flash)?;
        let mut r = self.rec;
        r.chain.written(next);
        if r.chain.done() {
            let size = r.chain.size;
            let mut bad = false;
            let h = head_of_by(size, |i, h| bad |= flash.hash(i, block_len(size, i), h).is_err());
            if bad {
                return Err(Stop::Flash);
            }
            if h != r.head {
                // Something under the written blocks changed: the whole loader again.
                let again = Record {
                    head: r.head,
                    chain: Chain { next_block: 0, expect: r.head, ..r.chain },
                    stage: Stage::Writing,
                    published: r.published,
                };
                let _ = store.put(&again);
                self.rec = again;
                return Err(Stop::NotVerified);
            }
            r.stage = Stage::Written;
        }
        store.put(&r).map_err(|_| Stop::NoRecord)?;
        self.rec = r;
        Ok(r.stage == Stage::Written)
    }

    /// The new loader started on this board and reported back: only now may the app rely on
    /// it (hand over, update itself).
    pub fn proven(&mut self, store: &mut impl Store) -> Result<(), Stop> {
        if self.rec.stage == Stage::Writing {
            return Err(Stop::Refused(Refused::NotALoader));
        }
        let r = Record { stage: Stage::Proven, ..self.rec };
        store.put(&r).map_err(|_| Stop::NoRecord)?;
        self.rec = r;
        Ok(())
    }
}





// -- No dead end: what the loader in place allows, and the way out of every state ---------
//
// docs/design/ota.md "No way into a dead end". The loader in place is the one the app hands
// over to (an app update, a crash loop, "restart into the loader"); the app itself can't
// replace its own slot, so an app update needs a loader that starts.

/// The factory partition's loader, as the app sees it at a moment.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Loader {
    /// The loader the lamp came with, a proven written one, or a write that hasn't touched
    /// the partition yet: hand over as always.
    Usable,
    /// Written and verified, not yet started here: the next update proves it first (a short
    /// visit and back), or a visit while the lamp is dark.
    Unproven,
    /// It started and gave up (`ldr_fail` = its marker's version): never handed over to; write
    /// a loader again (the same release later, or an older one known to be good).
    Failed,
    /// Half written or not verifying: finish the write, or write any other signed loader.
    Broken,
}

/// `failed`: `ldr_fail` equals the written loader's marker version.
pub fn loader_state(rec: Option<&Record>, factory_verifies: bool, failed: bool) -> Loader {
    if !factory_verifies {
        return Loader::Broken;
    }
    match rec {
        None => Loader::Usable,
        Some(r) => match r.stage {
            Stage::Proven => Loader::Usable,
            Stage::Writing if r.chain.next_block == 0 => Loader::Usable,
            Stage::Writing => Loader::Broken,
            Stage::Written if failed => Loader::Failed,
            Stage::Written => Loader::Unproven,
        },
    }
}

/// The record against the loader actually in the partition. A cable install keeps NVS (the
/// web flasher doesn't erase it), so a record can outlive the loader it describes; and the
/// store can fail after the last block. Checked by chain head, so only a whole read-back of
/// the partition ever drops a record or marks it written.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Fix {
    /// The record (or its absence) says what is in the partition.
    Keep,
    /// Drop the record: the partition holds a verifying loader that isn't the record's (it came
    /// by cable), or the lamp's own loader written back and read back whole (the lamp is as it
    /// came: no record, never `Proven` without a visit).
    Forget,
    /// Every block is in and the partition's head is the record's: only the last store failed.
    Written,
    /// No record and a verifying loader other than the noted own one: it came by cable, so it
    /// is the lamp's own now.
    NoteOwn,
    /// No loader that verifies, whatever the record says: half written.
    Torn,
}

/// `own`: the noted head and size of the lamp's own loader (the one it came with, or the last
/// proven), if noted. `verify()`: the partition holds an image that verifies (≈0.3 s);
/// `head(size)`: the chain head of its first `size` bytes, None if unreadable.
pub fn reconcile(
    rec: Option<&Record>,
    own: Option<([u8; 32], u32)>,
    verify: &mut dyn FnMut() -> bool,
    head: &mut dyn FnMut(u32) -> Option<[u8; 32]>,
) -> Fix {
    let own_in_place = |head: &mut dyn FnMut(u32) -> Option<[u8; 32]>| match own {
        Some((h, size)) => head(size) == Some(h),
        None => false,
    };
    let Some(r) = rec else {
        // No record: no write over the air touched the partition since the last whole
        // read-back (a write stores its record before its first erase, and drops it only
        // after one). With an own loader noted, it must be that one.
        if own.is_none() || own_in_place(head) {
            return Fix::Keep;
        }
        return if verify() { Fix::NoteOwn } else { Fix::Torn };
    };
    if r.stage == Stage::Writing && r.chain.next_block == 0 {
        // A begun write (its first block may have been erased before the store failed, or
        // the offer was refused at block 0). The record no longer says what was in place, so
        // only the lamp's own loader counts as usable: anything else (an unproven or failed
        // written loader, or a torn first sector) is judged half written, never handed over to.
        return match own {
            Some(_) if own_in_place(head) => Fix::Keep,
            Some(_) => Fix::Torn,
            None if verify() => Fix::Keep,
            None => Fix::Torn,
        };
    }
    if head(r.chain.size) == Some(r.head) {
        // Read back whole. The lamp's own loader, or a published one begun while the loader
        // in place was not proven: its record goes (it has run before; no visit is needed,
        // and the 1.19.5 loader has no marker to answer one). Any other: written.
        let back = r.published || own.map(|o| o.0) == Some(r.head);
        return match r.stage {
            Stage::Writing | Stage::Written if back => Fix::Forget,
            Stage::Writing => Fix::Written,
            _ => Fix::Keep,
        };
    }
    if verify() {
        Fix::Forget
    } else {
        Fix::Torn
    }
}

/// A loader offer, before anything is sent: the one that gave up here (`same_as_failed`: the
/// failed record's head) is not taken again. Any other signed loader is, in every state: a
/// proven loader still takes a newer one (a fault found later is fixed over the air), and an
/// unproven, torn or failed one takes any (the way back).
pub fn loader_offer(state: Loader, same_as_failed: bool) -> Result<(), &'static str> {
    if state == Loader::Failed && same_as_failed {
        return Err("loader_failed_here");
    }
    Ok(())
}

/// The offer's [`FLAG_PUBLISHED`] counts: set (and signed: the caller checked the signature
/// over the flags), and the loader in place is not proven. A proven loader keeps refusing it.
pub fn published_counts(flags: u32, state: Loader) -> bool {
    flags & FLAG_PUBLISHED != 0 && state != Loader::Usable
}

/// The first block of an offered loader: the lamp's own (the one it came with, or the last
/// proven; it has started here) needs no marker; any other must carry one that reports back,
/// or no visit could ever prove it. So once a new loader is proven, it is the lamp's own and
/// the 1.19.5 loader (no marker) is refused: the return package helps only while the new one
/// is unproven, torn or failed (`published`: [`published_counts`], the return package).
pub fn first_block(own: bool, reports_back: bool, published: bool) -> Result<(), &'static str> {
    if own || reports_back || published {
        Ok(())
    } else {
        Err("no_marker")
    }
}

/// Whether a start reads the partition's chain head (≈1 s for a whole loader): not with no
/// record or a proven one (nothing over the air changed it since; a cable install is caught
/// before the next hand-over, [`handover_check`]), but after a write: Writing or Written.
pub fn start_reads_head(rec: Option<&Record>) -> bool {
    matches!(rec, Some(r) if r.stage != Stage::Proven)
}

/// Right before an app update hands over to the loader (for the update, or for a proving
/// visit within it): the record was just checked against the whole partition, `fix` the
/// first change that check made. No loader that verifies: no hand-over (loader_unproven), the
/// app keeps running. A verifying loader put on by cable since (the record dropped, or noted
/// as the lamp's own) is a lamp that never had one written over the air: the update goes on
/// in the same request. Otherwise the way goes by the loader's state as always
/// ([`app_update_way`]): this never makes an unproven, torn or failed record trusted.
pub fn handover_check(fix: Fix) -> Result<(), &'static str> {
    match fix {
        Fix::Torn => Err("loader_unproven"),
        Fix::Keep | Fix::Forget | Fix::NoteOwn | Fix::Written => Ok(()),
    }
}

/// What the app takes the loader in place to be after a block it sent. `None`: judge it from
/// the partition again ([`reconcile`]), since the block may have erased or written its sector
/// before it stopped (a failed store after block 0 leaves the record at block 0).
pub fn loader_after_block(r: Result<bool, Stop>, was: Loader) -> Option<Loader> {
    match r {
        Ok(false) => Some(Loader::Broken),
        Ok(true) => Some(Loader::Unproven),
        Err(Stop::Refused(_)) => Some(was), // checked before its sector: untouched
        Err(Stop::NotVerified) => Some(Loader::Broken),
        Err(Stop::NoRecord | Stop::Flash) => None,
    }
}

/// The app may hand over to the loader in place (update, crash loop, restart into it).
pub fn ldr_ok(state: Loader) -> bool {
    state == Loader::Usable
}

/// What an app update offer does.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UpdateWay {
    /// Hand over to the loader in place, as always.
    Go,
    /// Visit the written loader first (`OTA_HANDOFF_PROBE`, a few seconds dark, expected in an
    /// update the user just started), then the client offers the update again.
    ProveFirst,
    /// No loader to update in: write one first (`loader_unproven`); over Wi-Fi or Bluetooth.
    WriteLoader,
}

pub fn app_update_way(state: Loader) -> UpdateWay {
    match state {
        Loader::Usable => UpdateWay::Go,
        Loader::Unproven => UpdateWay::ProveFirst,
        Loader::Failed | Loader::Broken => UpdateWay::WriteLoader,
    }
}

/// A user's explicit "restart into the updater" (ota_reboot target=1).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RecoveryWay {
    /// Hand over to the loader in place and stay in it.
    Stay,
    /// A written loader not started here yet: the user asked for the dark time, so the visit
    /// proves it and the lamp stays in it. If it doesn't prove itself the loader goes back to the
    /// app by itself (idle return, or its failed-start count), and the app says why
    /// ([`after_stay_visit`]).
    ProveAndStay,
    /// No loader to stay in (`loader_unproven`: one has to be written first).
    Refuse,
}

pub fn recovery_way(state: Loader) -> RecoveryWay {
    match state {
        Loader::Usable => RecoveryWay::Stay,
        Loader::Unproven => RecoveryWay::ProveAndStay,
        Loader::Failed | Loader::Broken => RecoveryWay::Refuse,
    }
}

/// Back in the app after a [`RecoveryWay::ProveAndStay`] visit: None if the loader proved itself
/// (the user's stay simply ended), else why it didn't.
pub fn after_stay_visit(state: Loader) -> Option<&'static str> {
    match state {
        Loader::Usable => None,
        Loader::Unproven => Some("loader_not_proven"),
        Loader::Failed => Some("loader_failed_here"),
        Loader::Broken => Some("loader_broken"),
    }
}

/// May a loader write begin (or resume) now? With a loader in place: [`may_write`] (proven app,
/// good starts; Wi-Fi only on 4 MB). Without one (Failed, Broken) there is nothing left to
/// protect: any link, Bluetooth included, so a lamp whose Wi-Fi never comes back still gets
/// a loader again.
pub fn may_write_loader(state: Loader, good_starts: u8, stable: bool, link: Link, big_flash: bool) -> Result<(), Wait> {
    match state {
        Loader::Failed | Loader::Broken => Ok(()),
        Loader::Usable | Loader::Unproven => may_write(good_starts, stable, link, big_flash),
    }
}

/// A user's "forget Wi-Fi" waits only while there is no loader in place (the app says why,
/// and how long: until the write is finished, about 12 minutes over Bluetooth).
pub fn forget_wifi_waits(state: Loader) -> bool {
    matches!(state, Loader::Failed | Loader::Broken)
}

/// Why a proving visit is taken now.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Chance {
    /// The user just started an update: a short dark time is expected anyway.
    Update,
    /// The lamp is off or dark and nobody uses it.
    Dark,
    /// No other chance for [`OVERDUE_MS`]: one lamp at a time, never two of a mesh together.
    Overdue,
}

/// (c) stays off: measured at 8 s dark, a visit nobody asked for while a look runs breaks
/// "effects keep running"; (b) already keeps an unproven loader from blocking an update.
pub const OVERDUE_ENABLED: bool = false;
pub const OVERDUE_MS: u64 = 24 * 3600 * 1000;
/// Automatic visits without an answer (neither `ldr_up` nor `ldr_fail`) per written loader;
/// after them only an update the user starts visits again (or a write of a loader).
pub const AUTO_VISITS: u8 = 3;

/// The lamp's situation for a proving visit.
#[derive(Clone, Copy, Debug, Default)]
pub struct Moment {
    pub update_started: bool,
    /// Off, or dark (power target off).
    pub dark: bool,
    /// An app connected, something timed due soon, a mesh member's group look, cue or beat.
    pub in_use: bool,
    pub auto_visits: u8,
    /// Since the written loader's last chance (ms).
    pub since_chance_ms: u64,
    pub mesh_member: bool,
    /// No other member of the mesh is on a visit (the mesh's turn is ours).
    pub mesh_turn: bool,
}

pub fn probe_now(state: Loader, m: &Moment, overdue_enabled: bool) -> Option<Chance> {
    if state != Loader::Unproven {
        return None;
    }
    if m.update_started {
        return Some(Chance::Update);
    }
    if m.auto_visits >= AUTO_VISITS {
        return None;
    }
    if m.dark && !m.in_use {
        return Some(Chance::Dark);
    }
    if overdue_enabled && m.since_chance_ms >= OVERDUE_MS && (!m.mesh_member || m.mesh_turn) {
        return Some(Chance::Overdue);
    }
    None
}

/// The record's stored form: head[32] version size next_block (u32le) expect[32] stage.
pub const RECORD_LEN: usize = 32 + 12 + 32 + 1;

impl Record {
    pub fn encode(&self) -> [u8; RECORD_LEN] {
        let mut o = [0u8; RECORD_LEN];
        o[..32].copy_from_slice(&self.head);
        o[32..36].copy_from_slice(&self.chain.version.to_le_bytes());
        o[36..40].copy_from_slice(&self.chain.size.to_le_bytes());
        o[40..44].copy_from_slice(&self.chain.next_block.to_le_bytes());
        o[44..76].copy_from_slice(&self.chain.expect);
        o[76] = match self.stage {
            Stage::Writing => 1,
            Stage::Written => 2,
            Stage::Proven => 3,
        } | if self.published { 0x80 } else { 0 };
        o
    }

    pub fn decode(b: &[u8]) -> Option<Record> {
        if b.len() != RECORD_LEN {
            return None;
        }
        let u = |o: usize| u32::from_le_bytes([b[o], b[o + 1], b[o + 2], b[o + 3]]);
        let published = b[76] & 0x80 != 0;
        let stage = match b[76] & 0x7f {
            1 => Stage::Writing,
            2 => Stage::Written,
            3 => Stage::Proven,
            _ => return None,
        };
        let mut head = [0u8; 32];
        head.copy_from_slice(&b[..32]);
        let mut expect = [0u8; 32];
        expect.copy_from_slice(&b[44..76]);
        let chain = Chain { version: u(32), size: u(36), next_block: u(40), expect };
        if chain.size == 0 || chain.next_block > blocks(chain.size) {
            return None;
        }
        Some(Record { head, chain, stage, published })
    }
}

// -- C side (ota_ffi.h) -------------------------------------------------------------------
//
// The store and the factory sectors are the app's (NVS, esp_partition), passed in as plain
// function pointers so this crate references no symbol the loader lacks.

/// The app's record store and factory sectors.
#[repr(C)]
pub struct OtaLdrIo {
    /// Store the record durably (set + commit). False: not stored.
    pub put: unsafe extern "C" fn(rec: *const u8, len: usize) -> bool,
    /// Read the record back. False: none.
    pub get: unsafe extern "C" fn(rec: *mut u8, len: usize) -> bool,
    /// Erase sector `i` of the factory partition and write `len` bytes into it.
    pub write: unsafe extern "C" fn(i: u32, p: *const u8, len: usize) -> bool,
    /// Read `len` bytes at byte `off` of the factory partition.
    pub read: unsafe extern "C" fn(off: u32, p: *mut u8, len: usize) -> bool,
}

struct IoStore<'a>(&'a OtaLdrIo);
impl Store for IoStore<'_> {
    fn put(&mut self, r: &Record) -> Result<(), ()> {
        let b = r.encode();
        if unsafe { (self.0.put)(b.as_ptr(), b.len()) } {
            Ok(())
        } else {
            Err(())
        }
    }
    fn get(&self) -> Option<Record> {
        let mut b = [0u8; RECORD_LEN];
        if unsafe { (self.0.get)(b.as_mut_ptr(), b.len()) } {
            Record::decode(&b)
        } else {
            None
        }
    }
}

struct IoSectors<'a>(&'a OtaLdrIo);
impl Sectors for IoSectors<'_> {
    fn write(&mut self, i: u32, block: &[u8]) -> Result<(), ()> {
        if unsafe { (self.0.write)(i, block.as_ptr(), block.len()) } {
            Ok(())
        } else {
            Err(())
        }
    }
    fn hash(&mut self, i: u32, len: usize, h: &mut Sha256) -> Result<(), ()> {
        let mut buf = [0u8; 256];
        let mut off = 0;
        while off < len {
            let n = (len - off).min(buf.len());
            if !unsafe { (self.0.read)((i as usize * BLOCK + off) as u32, buf.as_mut_ptr(), n) } {
                return Err(());
            }
            h.update(&buf[..n]);
            off += n;
        }
        Ok(())
    }
}

static mut SESSION: Option<Session> = None;

/// Refusal codes of the C functions (negative).
pub const LDRW_NOT_A_LOADER: i32 = -1;
pub const LDRW_BAD_BLOCK: i32 = -2;
pub const LDRW_BAD_LENGTH: i32 = -3;
pub const LDRW_BAD_END: i32 = -4;
pub const LDRW_DONE: i32 = -5;
pub const LDRW_NO_RECORD: i32 = -6;
pub const LDRW_NOT_VERIFIED: i32 = -7;
pub const LDRW_FLASH: i32 = -8;
pub const LDRW_NO_SESSION: i32 = -9;

fn code(s: Stop) -> i32 {
    match s {
        Stop::Refused(Refused::NotALoader) => LDRW_NOT_A_LOADER,
        Stop::Refused(Refused::BadBlock) => LDRW_BAD_BLOCK,
        Stop::Refused(Refused::BadLength) => LDRW_BAD_LENGTH,
        Stop::Refused(Refused::BadEnd) => LDRW_BAD_END,
        Stop::Refused(Refused::Done) => LDRW_DONE,
        Stop::NoRecord => LDRW_NO_RECORD,
        Stop::NotVerified => LDRW_NOT_VERIFIED,
        Stop::Flash => LDRW_FLASH,
    }
}

/// Where the stored record stands, for status and the gates.
#[repr(C)]
pub struct OtaLdrwState {
    /// 0 none, 1 writing, 2 written, 3 proven.
    pub stage: u8,
    pub version: u32,
    pub size: u32,
    pub next_block: u32,
    /// The record's chain head (the loader's identity; zero with no record).
    pub head: [u8; 32],
}

/// Begin or resume writing loader `manifest` (its signature already verified by the caller
/// against the ring and key state). 1: a new write from block 0 (the caller clears the old
/// loader's `ldr_up`/`ldr_fail` notes before the first block); 0: resumed; <0 refused.
///
/// # Safety
/// `io` valid; `manifest` points to `len` bytes.
#[no_mangle]
pub unsafe extern "C" fn ota_ldrw_begin(
    io: *const OtaLdrIo,
    manifest: *const u8,
    len: usize,
    floor: u32,
    state: u8,
) -> i32 {
    let (Some(io), false) = (io.as_ref(), manifest.is_null()) else { return LDRW_NO_SESSION };
    let Some(m) = Manifest::decode(core::slice::from_raw_parts(manifest, len)) else { return LDRW_NOT_A_LOADER };
    if !loader_acceptable(&m, floor) {
        return LDRW_NOT_A_LOADER;
    }
    let mut st = IoStore(io);
    let before = st.get();
    match Session::begin_as(&m, published_counts(m.flags, state_of(state)), &mut st) {
        Ok(s) => {
            let fresh = before != Some(s.rec);
            *core::ptr::addr_of_mut!(SESSION) = Some(s);
            fresh as i32
        }
        Err(e) => code(e),
    }
}

/// One record of the stream (block + the next record's hash). 0: more to come; 1: the last,
/// and the factory partition verifies (Written); <0 refused (nothing more written).
///
/// # Safety
/// `io` valid; `block` points to `len` bytes, `next` to 32.
#[no_mangle]
pub unsafe extern "C" fn ota_ldrw_block(io: *const OtaLdrIo, block: *const u8, len: usize, next: *const u8) -> i32 {
    let Some(io) = io.as_ref() else { return LDRW_NO_SESSION };
    let Some(s) = (*core::ptr::addr_of_mut!(SESSION)).as_mut() else { return LDRW_NO_SESSION };
    if block.is_null() || next.is_null() {
        return LDRW_BAD_LENGTH;
    }
    let mut n = [0u8; 32];
    n.copy_from_slice(core::slice::from_raw_parts(next, 32));
    match s.block(core::slice::from_raw_parts(block, len), &n, &mut IoStore(io), &mut IoSectors(io)) {
        Ok(done) => done as i32,
        Err(e) => code(e),
    }
}

/// The written loader started here and reported back (`ldr_up` = its version): Proven.
///
/// # Safety
/// `io` valid.
#[no_mangle]
pub unsafe extern "C" fn ota_ldrw_proven(io: *const OtaLdrIo) -> i32 {
    let Some(io) = io.as_ref() else { return LDRW_NO_SESSION };
    let mut st = IoStore(io);
    let Some(rec) = st.get() else { return LDRW_NO_SESSION };
    let mut s = Session { rec };
    match s.proven(&mut st) {
        Ok(()) => 0,
        Err(e) => code(e),
    }
}

/// The stored record (stage 0: none).
///
/// # Safety
/// `io` valid, `out` writable.
#[no_mangle]
pub unsafe extern "C" fn ota_ldrw_state(io: *const OtaLdrIo, out: *mut OtaLdrwState) -> bool {
    let (Some(io), Some(out)) = (io.as_ref(), out.as_mut()) else { return false };
    *out = match IoStore(io).get() {
        None => OtaLdrwState { stage: 0, version: 0, size: 0, next_block: 0, head: [0; 32] },
        Some(r) => OtaLdrwState {
            stage: match r.stage {
                Stage::Writing => 1,
                Stage::Written => 2,
                Stage::Proven => 3,
            },
            version: r.chain.version,
            size: r.chain.size,
            next_block: r.chain.next_block,
            head: r.head,
        },
    };
    true
}

/// The chain head of the first `size` bytes of the factory partition: the loader in place,
/// so a later write of exactly it is known (it has run here: proven at once).
///
/// # Safety
/// `io` valid, `out` writable for 32 bytes.
#[no_mangle]
pub unsafe extern "C" fn ota_ldrw_head_of_factory(io: *const OtaLdrIo, size: u32, out: *mut u8) -> bool {
    let Some(io) = io.as_ref() else { return false };
    if out.is_null() || size == 0 {
        return false;
    }
    let mut f = IoSectors(io);
    let mut bad = false;
    let h = head_of_by(size, |i, h| bad |= f.hash(i, block_len(size, i), h).is_err());
    if bad {
        return false;
    }
    core::ptr::copy_nonoverlapping(h.as_ptr(), out, 32);
    true
}

/// [`reconcile`] of the stored record: 0 keep, 1 forget (the caller removes the record),
/// 2 written (stored here), 3 note own (the caller notes the loader in place), 4 torn.
/// `own`: 36 bytes (head, size LE) or null; `verify`: the partition's image verifies.
///
/// # Safety
/// `io` valid; `own` null or 36 readable bytes.
#[no_mangle]
pub unsafe extern "C" fn ota_ldrw_reconcile(io: *const OtaLdrIo, own: *const u8, verify: extern "C" fn() -> bool) -> u8 {
    ota_ldrw_reconcile_cached(io, own, verify, core::ptr::null())
}

/// Chain heads of the partition read already this start (by [`ota_ldrw_head_step`], a block
/// per loop pass), valid until the partition is written: `n` entries of (size, head).
#[repr(C)]
pub struct OtaLdrwHeads {
    pub n: u32,
    pub size: [u32; 2],
    pub head: [[u8; 32]; 2],
}

/// A partition head walk in progress ([`HeadWalk`]).
#[repr(C)]
pub struct OtaLdrwWalk {
    pub size: u32,
    pub left: u32,
    pub next: [u8; 32],
}

/// Starts a walk of the partition's first `size` bytes.
///
/// # Safety
/// `w` valid.
#[no_mangle]
pub unsafe extern "C" fn ota_ldrw_walk_begin(w: *mut OtaLdrwWalk, size: u32) {
    if let Some(w) = w.as_mut() {
        let h = HeadWalk::new(size);
        w.size = h.size;
        w.left = h.left;
        w.next = h.next;
    }
}

/// Up to `n` more blocks of the walk: 1 done (the head in `out`), 0 not yet, -1 a read failed.
///
/// # Safety
/// `io`, `w` valid; `out` 32 bytes.
#[no_mangle]
pub unsafe extern "C" fn ota_ldrw_head_step(io: *const OtaLdrIo, w: *mut OtaLdrwWalk, n: u32, out: *mut u8) -> i32 {
    let (Some(io), Some(w)) = (io.as_ref(), w.as_mut()) else { return -1 };
    let mut hw = HeadWalk { size: w.size, left: w.left, next: w.next };
    let mut f = IoSectors(io);
    let mut bad = false;
    let size = hw.size;
    let r = hw.step(n, |i, h| bad |= f.hash(i, block_len(size, i), h).is_err());
    w.left = hw.left;
    w.next = hw.next;
    if bad {
        return -1;
    }
    match r {
        Some(h) if !out.is_null() => {
            core::ptr::copy_nonoverlapping(h.as_ptr(), out, 32);
            1
        }
        Some(_) => 1,
        None => 0,
    }
}

/// [`ota_ldrw_reconcile`] using the heads in `heads` (may be null) before reading any itself.
///
/// # Safety
/// `io` valid; `own` null or 36 bytes; `heads` null or valid.
#[no_mangle]
pub unsafe extern "C" fn ota_ldrw_reconcile_cached(
    io: *const OtaLdrIo,
    own: *const u8,
    verify: extern "C" fn() -> bool,
    heads: *const OtaLdrwHeads,
) -> u8 {
    let Some(io) = io.as_ref() else { return 0 };
    let heads = heads.as_ref();
    let own = (!own.is_null()).then(|| {
        let b = core::slice::from_raw_parts(own, 36);
        let mut h = [0u8; 32];
        h.copy_from_slice(&b[..32]);
        (h, u32::from_le_bytes([b[32], b[33], b[34], b[35]]))
    });
    let mut st = IoStore(io);
    let rec = st.get();
    let mut f = IoSectors(io);
    let fix = reconcile(rec.as_ref(), own, &mut || verify(), &mut |size| {
        if let Some(c) = heads {
            for k in 0..(c.n as usize).min(2) {
                if c.size[k] == size {
                    return Some(c.head[k]);
                }
            }
        }
        let mut bad = false;
        let h = head_of_by(size, |i, h| bad |= f.hash(i, block_len(size, i), h).is_err());
        (!bad).then_some(h)
    });
    match fix {
        Fix::Keep => 0,
        Fix::Forget => 1,
        Fix::Written => {
            let Some(r) = rec else { return 0 };
            let mut c = r.chain;
            c.next_block = blocks(c.size);
            c.expect = END; // as the last block's store would have left it
            match st.put(&Record { stage: Stage::Written, chain: c, ..r }) {
                Ok(()) => 2,
                Err(()) => 0,
            }
        }
        Fix::NoteOwn => 3,
        Fix::Torn => 4,
    }
}

/// [`loader_after_block`] of a block's result code: a state, or 0xFF to judge again.
#[no_mangle]
pub extern "C" fn ota_ldrw_after_block(rc: i32, was: u8) -> u8 {
    let r = match rc {
        0 => Ok(false),
        1 => Ok(true),
        LDRW_NO_RECORD => Err(Stop::NoRecord),
        LDRW_FLASH => Err(Stop::Flash),
        LDRW_NOT_VERIFIED => Err(Stop::NotVerified),
        _ => Err(Stop::Refused(Refused::BadBlock)),
    };
    match loader_after_block(r, state_of(was)) {
        Some(l) => l as u8,
        None => OTA_LDRW_JUDGE,
    }
}

/// [`loader_offer`]: 0 take it, 1 loader_failed_here.
#[no_mangle]
pub extern "C" fn ota_ldrw_offer(state: u8, same_as_failed: bool) -> u8 {
    loader_offer(state_of(state), same_as_failed).is_err() as u8
}

/// [`first_block`]: 0 take it, 1 no_marker.
#[no_mangle]
pub extern "C" fn ota_ldrw_first_block(own: bool, reports_back: bool) -> u8 {
    let published = unsafe { (*core::ptr::addr_of!(SESSION)).as_ref().is_some_and(|s| s.rec.published) };
    first_block(own, reports_back, published).is_err() as u8
}

/// [`start_reads_head`] of the stored record.
///
/// # Safety
/// `io` valid.
#[no_mangle]
pub unsafe extern "C" fn ota_ldrw_start_reads_head(io: *const OtaLdrIo) -> bool {
    let rec = io.as_ref().and_then(|io| IoStore(io).get());
    start_reads_head(rec.as_ref())
}

/// [`handover_check`]: null to hand over, else the reason (static, NUL-terminated).
/// `fix`: OTA_LDRW_FIX_*.
#[no_mangle]
pub extern "C" fn ota_ldrw_handover(fix: u8) -> *const core::ffi::c_char {
    let f = match fix {
        0 => Fix::Keep,
        1 => Fix::Forget,
        2 => Fix::Written,
        3 => Fix::NoteOwn,
        _ => Fix::Torn,
    };
    match handover_check(f) {
        Ok(()) => core::ptr::null(),
        Err(_) => c"loader_unproven".as_ptr(),
    }
}

/// [`ota_ldrw_after_block`]: judge the loader from the partition again.
pub const OTA_LDRW_JUDGE: u8 = 0xFF;

/// End this session (the record stays: a later begin with the same loader resumes).
#[no_mangle]
pub extern "C" fn ota_ldrw_end() {
    unsafe { *core::ptr::addr_of_mut!(SESSION) = None };
}

fn state_of(c: u8) -> Loader {
    match c {
        0 => Loader::Usable,
        1 => Loader::Unproven,
        2 => Loader::Failed,
        _ => Loader::Broken,
    }
}

fn link_of(c: u8) -> Link {
    match c {
        0 => Link::Wifi,
        1 => Link::Bluetooth,
        _ => Link::Staged,
    }
}

/// [`loader_state`] of the stored record: 0 usable, 1 unproven, 2 failed, 3 broken.
///
/// # Safety
/// `io` valid.
#[no_mangle]
pub unsafe extern "C" fn ota_ldrw_loader_state(io: *const OtaLdrIo, factory_verifies: bool, failed: bool) -> u8 {
    let rec = io.as_ref().and_then(|io| IoStore(io).get());
    loader_state(rec.as_ref(), factory_verifies, failed) as u8
}

/// [`app_update_way`]: 0 go, 1 prove first, 2 write a loader first.
#[no_mangle]
pub extern "C" fn ota_ldrw_update_way(state: u8) -> u8 {
    app_update_way(state_of(state)) as u8
}

/// [`recovery_way`]: 0 stay, 1 prove and stay, 2 refuse.
#[no_mangle]
pub extern "C" fn ota_ldrw_recovery_way(state: u8) -> u8 {
    match recovery_way(state_of(state)) {
        RecoveryWay::Stay => 0,
        RecoveryWay::ProveAndStay => 1,
        RecoveryWay::Refuse => 2,
    }
}

/// [`after_stay_visit`]: null if proven, else a static NUL-terminated reason.
#[no_mangle]
pub extern "C" fn ota_ldrw_after_stay_visit(state: u8) -> *const core::ffi::c_char {
    match after_stay_visit(state_of(state)) {
        None => core::ptr::null(),
        Some("loader_not_proven") => c"loader_not_proven".as_ptr(),
        Some("loader_failed_here") => c"loader_failed_here".as_ptr(),
        Some(_) => c"loader_broken".as_ptr(),
    }
}

/// [`may_write_loader`]: 0 may, 1 not proven, 2 Wi-Fi only. `link`: 0 Wi-Fi, 1 Bluetooth, 2 staged.
#[no_mangle]
pub extern "C" fn ota_ldrw_may_write(state: u8, good_starts: u8, stable: bool, link: u8, big_flash: bool) -> u8 {
    match may_write_loader(state_of(state), good_starts, stable, link_of(link), big_flash) {
        Ok(()) => 0,
        Err(Wait::NotProven) => 1,
        Err(Wait::WifiOnly) => 2,
    }
}

/// [`forget_wifi_waits`].
#[no_mangle]
pub extern "C" fn ota_ldrw_forget_waits(state: u8) -> bool {
    forget_wifi_waits(state_of(state))
}

/// [`Moment`] for C.
#[repr(C)]
pub struct OtaLdrwMoment {
    pub update_started: bool,
    pub dark: bool,
    pub in_use: bool,
    pub auto_visits: u8,
    pub since_chance_ms: u64,
    pub mesh_member: bool,
    pub mesh_turn: bool,
}

/// [`probe_now`] with [`OVERDUE_ENABLED`]: 0 not now, 1 update, 2 dark, 3 overdue.
///
/// # Safety
/// `m` valid.
#[no_mangle]
pub unsafe extern "C" fn ota_ldrw_probe_now(state: u8, m: *const OtaLdrwMoment) -> u8 {
    let Some(m) = m.as_ref() else { return 0 };
    let mo = Moment {
        update_started: m.update_started,
        dark: m.dark,
        in_use: m.in_use,
        auto_visits: m.auto_visits,
        since_chance_ms: m.since_chance_ms,
        mesh_member: m.mesh_member,
        mesh_turn: m.mesh_turn,
    };
    match probe_now(state_of(state), &mo, OVERDUE_ENABLED) {
        None => 0,
        Some(Chance::Update) => 1,
        Some(Chance::Dark) => 2,
        Some(Chance::Overdue) => 3,
    }
}
