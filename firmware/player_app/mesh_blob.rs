//! Effect sharing on the netstack player (docs/design/mesh-m6.md): the device's blob store
//! for `splanc_mesh::blob` and what the firmware does with scenes. A submodule of
//! mesh_ffi.rs: its state lives in the mesh's heap block, and blob bytes in heap buffers
//! that exist only while a blob is in use (off and idle cost nothing, desk #68).
//!
//! **Store.** Up to [`SLOTS`] blobs: the one being received, complete ones (served to
//! neighbours on request, applied by a scene), and one staged for the render task. A blob
//! equal to this fixture's persisted effect (`/lfs/fx.pb`, the deck-A frame it resumes at
//! boot) is found there by hash, so a member that already shows the shared effect never
//! fetches it again. Idle blobs are freed after [`IDLE_US`].
//!
//! **Scenes** (member). Hold only: answer "have". Apply: an effect frame is handed to the
//! render task (`lm_fx_stage`, main.cpp) for the first frame at/after its show-clock time,
//! so every fixture switches on the same frame; one whose time has passed (a late member)
//! or a catch-up loads at once on loopTask, as an app upload would. A state blob's frames
//! (uniform values, brightness, crossfade) are dispatched after it, each checked against
//! the relay allow-list. A catch-up does not reload the effect this fixture already shows.
//!
//! **Gateway.** `mesh_send{inner: submit_effect}` of any size (mesh_gw.rs `share`): the
//! frame is checked as the load would check it, copied into a slot and shared in two phases
//! (`MeshStack::distribute`); once every member holds it the gateway picks the time
//! (`lead_ms` ahead on the show clock), tells them, and stages its own copy for the same
//! frame. A member that syncs with the session later gets a catch-up: the effect (from
//! fx.pb) and a state blob of this fixture's current look (`lm_fx_scene_frames`).
//!
//! **Cues** ("mesh_cue", docs/design/mesh-m6.md "Cue, then switch at a given time"): a
//! share with `hold` runs the first phase only (every target fetches the blob and answers
//! "have"; nothing loads) and keeps the blob pinned here ([`Held`]); a share of the same
//! frame with `apply_at` then skips the fetch and tells every target to load it at that
//! show-clock time, the caller's, not `lead_ms` after the fetch. A share with `apply_at`
//! and no cue before it fetches as usual and switches at the caller's time. A member that
//! loads a scene after its time (it fetched late) answers OK with code [`LATE`].

use splanc_mesh::blob::{self, id_of, sha256, BlobId, BlobStore, Hash, SceneMsg};
use splanc_mesh::gateway::{arm, client_arm, relay_arm, ReplyMsg, Status};
use splanc_mesh::ports::Targets;
use splanc_mesh::stack::{OptUs, SendError};
use splanc_mesh::NodeId;

use crate::Mesh;

extern "C" {
    fn malloc(n: usize) -> *mut u8;
    fn free(p: *mut u8);
    fn esp_get_free_heap_size() -> u32;
    // main.cpp: the persisted deck-A effect frame (/lfs/fx.pb): its size with `buf` null,
    // else read into `buf` (`cap` bytes); 0 if there is none.
    fn lm_mesh_effect_file(buf: *mut u8, cap: u32) -> u32;
    // main.cpp: 1 when the last lm_mesh_effect_file's 0 meant "fx.pb is there but couldn't be
    // read now" (no heap), not "no effect".
    fn lm_mesh_effect_unread() -> u32;
    // main.cpp: 1 while a queued fx.pb waits for its record (a pair, #1991): one is stored even
    // when it is unchanged, so the frame doesn't wait out the timeout.
    fn lm_mesh_effect_held() -> u32;
    /// `cap` bytes of the persisted effect frame from byte `off` (the write queue's copy while
    /// one is queued): the bytes read.
    fn lm_mesh_effect_file_at(off: u32, buf: *mut u8, cap: u32) -> u32;
    // main.cpp: stage an effect frame for the render task (under the player mutex):
    // 1 staged (*replaced: an earlier one handed back), 0 its time has passed, -1 refused.
    // `since_us`: when the share reached this fixture; a choice its user makes later wins.
    fn lm_mesh_stage(frame: *const u8, len: u32, apply_at_ms: u32, since_us: i64, replaced: *mut *const u8) -> i32;
    // main.cpp: whether this fixture's user chose something for `deck` after `since_us`
    // (relay_main.cpp: never, the P4 knows).
    fn lm_mesh_user_chose_since(deck: u32, since_us: i64) -> bool;
    // main.cpp: the staged frame the render task applied, if any (persisted when it
    // loaded): 1 loaded, 2 refused, 3 the user chose since, 0 none yet (or the player is busy: try again).
    fn lm_mesh_staged_take(frame: *mut *const u8) -> u32;
    // main.cpp: this fixture's look as a state blob (lm_fx_scene_frames, under the mutex).
    fn lm_mesh_scene_frames(out: *mut u8, cap: u32) -> i32;
    // main.cpp: the scene cued last (scene_ffi.rs lm_scene_catch_up, under the mutex) as a
    // state blob, its store_scene and cue_scene; 0 when none is cued (relay_main.cpp: never).
    fn lm_mesh_scene_cued(out: *mut u8, cap: u32) -> u32;
    // main.cpp: deck B's loaded effect frame (null: none), D-465.
    fn lm_mesh_deckb_frame(len: *mut u32) -> *const u8;
    // loop_ffi.rs: a running loop decides what this fixture shows: true for a frame that
    // would change it (dropped from a catch-up).
    fn lm_loop_owns(frame: *const u8, len: usize) -> bool;
    // main.cpp / relay_main.cpp: the write counter of the persisted deck-A effect (fx.pb) in
    // `*gen`; 0 while it isn't known (a P4's front end: its copy of fx.pb is not current).
    fn lm_mesh_fx_gen(gen: *mut u32) -> u32;
    // main.cpp / relay_main.cpp: the member's [`LocalLook`] record (`/lfs/mesh_look.bin`) on
    // the chip that runs the mesh: its length (0: none); store `len` 0 erases it.
    fn lm_mesh_look_load(buf: *mut u8, cap: u32) -> u32;
    fn lm_mesh_look_store(buf: *const u8, len: u32) -> u32;
}

/// Where this member's deck-A effect (fx.pb) came from, and when: kept with the effect
/// (persisted, so it holds across a reboot) for the catch-up ordering rule. A catch-up
/// carries when the gateway's look last changed ([`SceneMsg::apply_at`] of a `CATCH_UP`:
/// mesh seconds + 1, 0 unknown); an effect this member loaded itself (not from the mesh) at
/// or after that change is newer than the mesh look, and the catch-up leaves it showing. A
/// member that missed a newer mesh-wide change (its local load is older) still takes it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LocalLook {
    /// sha256 of the fx.pb frame this record describes.
    pub hash: Hash,
    /// Loaded on this fixture (true), or applied from the mesh (false).
    pub local: bool,
    /// When it was first seen here: mesh seconds + 1 on synced mesh time, 0 unknown.
    pub at_s: u32,
}

/// The last change of the GROUP's look this fixture knows (an effect for the whole mesh),
/// apart from what it shows: one fixture given its own effect still knows the group's, and
/// its own is never taken for it. Kept in the record's file, behind the [`LocalLook`].
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct GroupLook {
    /// [`GroupLook::id_of`] the effect; 0 = none known (a new fixture, or a record written by
    /// older firmware): then nothing is concluded from it.
    pub id: [u8; 8],
    /// When it changed: mesh seconds + 1, 0 unknown.
    pub at_s: u32,
}

impl GroupLook {
    pub const LEN: usize = 8 + 4;
    /// In the id's last byte: a scene's (the rest is the scene's own hash).
    pub const SCENE: u8 = splanc_mesh::look::LookMsg::SCENE;

    pub fn known(&self) -> bool {
        self.id != [0; 8]
    }

    /// An effect's id from a `submit_effect` frame: its effect id and program only. The app
    /// may load it here directly and share it with the others, in frames that differ in how
    /// it is to be loaded (deck, switch time).
    ///
    /// Bytes 0..4: the start of the program's SHA-256. Bytes 4..8, little-endian: FNV-1a (32
    /// bit) of the `effect_id` without its top bit, so that an app knows its own effect again
    /// without compiling it. The top bit is left for a scene ([`GroupLook::SCENE`]).
    pub fn id_of(frame: &[u8]) -> [u8; 8] {
        let Some((_, fxb)) = submit_field(frame, 2) else { return [0; 8] };
        let mut id = [0u8; 8];
        id[..4].copy_from_slice(&sha256(fxb)[..4]);
        let h = effect_id(frame).iter().fold(0x811c_9dc5u32, |h, &x| (h ^ u32::from(x)).wrapping_mul(0x0100_0193));
        id[4..].copy_from_slice(&(h & 0x7fff_ffff).to_le_bytes());
        if id == [0; 8] {
            id[0] = 1;
        }
        id
    }
}

/// How the effect the mesh last applied here came ([`BlobState::mesh_fx`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct MeshFx {
    pub hash: Hash,
    /// When the group's look changed to it (0 unknown), if it came with that; None: now.
    pub change_s: Option<u32>,
    /// It is the group's look (false: a catch-up of a gateway that doesn't say, older
    /// firmware: it may hand out its own effect).
    pub group: bool,
}

/// `mesh_look.bin`: the [`LocalLook`], then the [`GroupLook`]. Older firmware wrote (and, after
/// a downgrade, reads) the first part only.
const RECORD_LEN: usize = LocalLook::LEN + GroupLook::LEN;

fn encode_record(l: &LocalLook, g: &GroupLook) -> [u8; RECORD_LEN] {
    let mut b = [0u8; RECORD_LEN];
    b[..LocalLook::LEN].copy_from_slice(&l.encode());
    b[LocalLook::LEN..LocalLook::LEN + 8].copy_from_slice(&g.id);
    b[LocalLook::LEN + 8..].copy_from_slice(&g.at_s.to_le_bytes());
    b
}

pub(crate) fn decode_record(b: &[u8]) -> (Option<LocalLook>, GroupLook) {
    let look = b.get(..LocalLook::LEN).and_then(LocalLook::decode);
    let mut g = GroupLook::default();
    if let (Some(_), RECORD_LEN) = (look, b.len()) {
        g.id.copy_from_slice(&b[LocalLook::LEN..LocalLook::LEN + 8]);
        g.at_s = u32::from_le_bytes([b[RECORD_LEN - 4], b[RECORD_LEN - 3], b[RECORD_LEN - 2], b[RECORD_LEN - 1]]);
    }
    (look, g)
}

impl LocalLook {
    /// `'L' 'K' version ‖ local ‖ at_s (4, LE) ‖ hash (32)`.
    pub const LEN: usize = 3 + 1 + 4 + 32;

    pub fn encode(&self) -> [u8; Self::LEN] {
        let mut b = [0u8; Self::LEN];
        b[..3].copy_from_slice(b"LK\x01");
        b[3] = self.local as u8;
        b[4..8].copy_from_slice(&self.at_s.to_le_bytes());
        b[8..].copy_from_slice(&self.hash);
        b
    }

    pub fn decode(b: &[u8]) -> Option<LocalLook> {
        if b.len() != Self::LEN || &b[..3] != b"LK\x01" || b[3] > 1 {
            return None;
        }
        let mut hash = [0u8; 32];
        hash.copy_from_slice(&b[8..]);
        Some(LocalLook { hash, local: b[3] == 1, at_s: u32::from_le_bytes(b[4..8].try_into().ok()?) })
    }

    /// The record after fx.pb was (re)read as `hash` (`now_s`: mesh seconds + 1, or 0 when
    /// mesh time isn't synced): unchanged while the effect is the one it describes (a
    /// reboot, or a rewrite of the same frame), else new: from the mesh when `hash` is the
    /// effect the mesh last applied here (`mesh_fx`), loaded here otherwise.
    ///
    /// With no synced time the new record's time is the latest known moment the effect came
    /// AFTER: the previous record's time (a record that doesn't match fx.pb at boot: the
    /// effect changed after it, and a power cut took the new record with it) or `floor_s`,
    /// the last synced mesh second this run saw (the effect changed while the mesh was
    /// paused). A catch-up of an older change then leaves it showing; one of a change after
    /// that moment applies, so a lamp that was off for a week with an old record never keeps
    /// its old effect against the group's newer look. 0 (nothing known) keeps the old rule.
    pub fn observe(prev: Option<LocalLook>, hash: Hash, mesh_fx: Option<Hash>, now_s: u32, floor_s: u32) -> LocalLook {
        match prev {
            Some(p) if p.hash == hash => p,
            _ => {
                let at_s = if now_s != 0 { now_s } else { floor_s.max(prev.map_or(0, |p| p.at_s)) };
                LocalLook { hash, local: mesh_fx != Some(hash), at_s }
            }
        }
    }

    /// Whether a catch-up of the look changed at `change_s` (0 unknown) leaves this fixture's
    /// effect, `current` (fx.pb's hash), showing: it is the one this record describes, it was
    /// loaded here, and not before that change. Unknown times keep the old rule (it applies).
    pub fn keeps(rec: Option<LocalLook>, current: Option<Hash>, change_s: u32) -> bool {
        match (rec, current) {
            (Some(r), Some(h)) => r.local && r.hash == h && r.at_s != 0 && change_s != 0 && r.at_s >= change_s,
            _ => false,
        }
    }
}

/// How often the member re-reads fx.pb's write counter when it isn't known yet.
/// An effect that turns up this long after a [`BlobState::group_ctl_ms`] control isn't its.
const GROUP_CTL_MS: u32 = 10_000;
/// A relayed cue is dispatched within this (one per loop pass, right after the tick).
const GROUP_SCENE_MS: u32 = 500;
/// Lamps' mesh seconds agree to well within this.
const CLOCK_SLACK_S: u32 = 2;
/// Kept look times are judged only on a mesh time at least this old (#2401): lamps that restarted
/// together found one near 0 and share it at once, for the seconds until the link to a running
/// group comes up (8 to 15 s on boards). A link that takes longer (the group on another channel)
/// meets kept times already judged against the lamps' own fresh time: a newer change of theirs can
/// then lose to the group's.
const FRESH_S: u32 = 30;
const LOOK_POLL_US: i64 = 1_000_000;

/// How long a catch-up waits for this member's fx.pb to be known ([`scene_work`]). On a P4 the
/// mesh runs on the C6 front end, which knows fx.pb through a copy it fetches over the link:
/// none until the link is up (a P4 boot reaches it 3.6-4.0 s after reset, n=116 boots on the
/// rig), then within a heartbeat (0.1 s), the copy poll (0.5 s) and one fetch (at most 1 s,
/// retried after 0.5 s): ~6.1 s at worst from a catch-up that arrives at the reset. 10 s
/// leaves room for one more failed fetch. A C6 player reads its own fx.pb: never waits.
const CATCHUP_WAIT_US: i64 = 10_000_000;

/// Blobs a fixture holds at once (receiving + complete + staged).
pub const SLOTS: usize = 4;
/// A complete blob nobody asked for in this long is freed.
pub const IDLE_US: i64 = 20_000_000;
/// The state blob's buffer (uniform values of a rich effect, brightness, crossfade).
pub const STATE_MAX: usize = 768;
/// How far ahead a share's switch goes when the app gives no `lead_ms` (a staged load has
/// to reach every member: one scene packet, ACKed unicasts).
pub const DEFAULT_LEAD_MS: u32 = 250;
/// A cue's blob stays pinned on the gateway this long waiting for its switch.
pub const HELD_US: i64 = 30_000_000;
/// A member's answer to a scene it loaded after the scene's time (`MeshMemberResult.code`
/// with status OK): it switched on arrival, late.
pub const LATE: u16 = 0xb011;
/// A member's answer to a group module (docs/design/led-groups.md §5.2; status FAILED):
/// built for other groups than its own (the host's copy of them is out of date) ...
pub const STALE_MODULE: u16 = 0xb020;
/// ... not a valid module ...
pub const BAD_MODULE: u16 = 0xb021;
/// ... over the member's effect size.
pub const MODULE_TOO_LARGE: u16 = 0xb022;
/// How long a module share collects answers when the app gives no `timeout_ms`.
pub const MODULE_TIMEOUT_US: i64 = 10_000_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SlotState {
    Free,
    Rx,
    Held,
    /// Handed to the render task (do not free before it is taken back).
    Staged,
}

#[derive(Clone, Copy)]
pub struct Slot {
    pub ptr: *mut u8,
    pub len: usize,
    pub hash: Hash,
    pub state: SlotState,
    pub used_us: i64,
    /// Read from /lfs/fx.pb (this fixture shows it already).
    pub fxpb: bool,
    /// The gateway's share source: kept until the share is over.
    pub pinned: bool,
}

impl Slot {
    const FREE: Slot = Slot { ptr: core::ptr::null_mut(), len: 0, hash: [0; 32], state: SlotState::Free, used_us: 0, fxpb: false, pinned: false };

    fn bytes(&self) -> &[u8] {
        // SAFETY: a non-free slot owns `len` bytes at `ptr`.
        unsafe { core::slice::from_raw_parts(self.ptr, self.len) }
    }

    fn release(&mut self) {
        if !self.ptr.is_null() {
            unsafe {
                // The bytes may be an effect someone paid for: don't leave them in freed heap.
                core::ptr::write_bytes(self.ptr, 0, self.len);
                free(self.ptr);
            }
        }
        *self = Slot::FREE;
    }
}

#[derive(Clone, Copy, Default)]
pub struct SlotStats {
    pub allocs: u32,
    pub alloc_fail: u32,
    pub fxpb_hits: u32,
    pub freed: u32,
    pub bytes: usize,
    pub peak: usize,
}

/// The device's [`BlobStore`] (in the mesh block).
pub struct Slots {
    pub s: [Slot; SLOTS],
    pub now_us: i64,
    pub stats: SlotStats,
    /// fx.pb's write counter when the `fxpb` slot was read: that slot is fx.pb only while the
    /// counter is still there (a new effect of the same size is another frame).
    pub fxpb_gen: Option<u32>,
}

impl Slots {
    pub fn new() -> Slots {
        Slots { s: [Slot::FREE; SLOTS], now_us: 0, stats: SlotStats::default(), fxpb_gen: None }
    }

    fn total(&self) -> usize {
        self.s.iter().filter(|s| s.state != SlotState::Free).map(|s| s.len).sum()
    }

    /// A free slot, evicting the oldest idle complete one if need be.
    fn alloc(&mut self, len: usize) -> Option<usize> {
        let i = match self.s.iter().position(|s| s.state == SlotState::Free) {
            Some(i) => i,
            None => {
                let i = (0..SLOTS).filter(|&i| self.s[i].state == SlotState::Held && !self.s[i].pinned).min_by_key(|&i| self.s[i].used_us)?;
                self.s[i].release();
                self.stats.freed += 1;
                i
            }
        };
        #[cfg(test)]
        let refused = crate::tests::heap::take_failure();
        #[cfg(not(test))]
        let refused = false;
        let p = if refused { core::ptr::null_mut() } else { unsafe { malloc(len.max(1)) } };
        if p.is_null() {
            self.stats.alloc_fail += 1;
            return None;
        }
        self.stats.allocs += 1;
        self.s[i] = Slot { ptr: p, len, hash: [0; 32], state: SlotState::Rx, used_us: self.now_us, fxpb: false, pinned: false };
        Some(i)
    }

    fn note(&mut self) {
        self.stats.bytes = self.total();
        self.stats.peak = self.stats.peak.max(self.stats.bytes);
    }

    /// Keep a copy of `b` as a complete blob (the gateway's share, a state blob).
    pub fn put(&mut self, b: &[u8], pinned: bool) -> Option<usize> {
        let h = sha256(b);
        if let Some(i) = self.held(&h) {
            self.s[i].pinned |= pinned;
            return Some(i);
        }
        let i = self.alloc(b.len())?;
        unsafe { core::ptr::copy_nonoverlapping(b.as_ptr(), self.s[i].ptr, b.len()) };
        self.s[i].hash = h;
        self.s[i].state = SlotState::Held;
        self.s[i].pinned = pinned;
        self.note();
        Some(i)
    }

    /// The complete blob `h`, by slot.
    pub fn held(&self, h: &Hash) -> Option<usize> {
        self.s.iter().position(|s| matches!(s.state, SlotState::Held | SlotState::Staged) && s.hash == *h)
    }

    /// The SHA-256 of fx.pb (`n` bytes), the held copy's when it is current, else read in
    /// 256 B pieces through the stack: the local-look record needs only the hash, and a copy
    /// wanted a heap block of the effect's size (none at 560+560 with the mesh on for a
    /// 4,011 B effect; HITL c6-86ff9c 12-28). None: the file changed under the read.
    pub fn fxpb_hash(&self, n: usize) -> Option<Hash> {
        let mut gen = 0u32;
        let known = unsafe { lm_mesh_fx_gen(&mut gen) } != 0;
        if known && self.fxpb_gen == Some(gen) {
            if let Some(s) = self.s.iter().find(|s| s.fxpb && s.state != SlotState::Free && s.len == n) {
                return Some(s.hash);
            }
        }
        let mut h = swarm_net::crypto::Sha256::new();
        let mut buf = [0u8; 256];
        let mut off = 0usize;
        while off < n {
            let want = (n - off).min(buf.len());
            let got = unsafe { lm_mesh_effect_file_at(off as u32, buf.as_mut_ptr(), want as u32) } as usize;
            if got != want {
                return None;
            }
            h.update(&buf[..got]);
            off += got;
        }
        // A write meanwhile (even of the same size) makes the pieces a mix: again later.
        let mut gen2 = 0u32;
        let moved = unsafe { lm_mesh_fx_gen(&mut gen2) } == 0 || (known && gen2 != gen);
        if moved || unsafe { lm_mesh_effect_file(core::ptr::null_mut(), 0) } as usize != n {
            return None;
        }
        Some(h.finish())
    }

    /// This fixture's persisted effect frame, as a complete blob (it is what a catch-up
    /// sends, and what a member already showing the effect has). Its slot.
    pub fn load_fxpb(&mut self) -> Option<usize> {
        let mut gen = 0u32;
        let known = unsafe { lm_mesh_fx_gen(&mut gen) } != 0;
        let n = unsafe { lm_mesh_effect_file(core::ptr::null_mut(), 0) } as usize;
        if n == 0 || n > blob::BLOB_MAX {
            return None;
        }
        // The copy read before, while fx.pb hasn't been written since. Not by its size: an
        // app's effect change is often the same program with other constants (same size), and
        // taking the old copy for it made a catch-up skip as "already showing" and the
        // LocalLook record miss the local load.
        if known && self.fxpb_gen == Some(gen) {
            if let Some(i) = self.s.iter().position(|s| s.fxpb && s.state != SlotState::Free && s.len == n) {
                return Some(i);
            }
        }
        for s in self.s.iter_mut() {
            s.fxpb = false;
        }
        self.fxpb_gen = None;
        let i = self.alloc(n)?;
        let got = unsafe { lm_mesh_effect_file(self.s[i].ptr, n as u32) } as usize;
        if got != n {
            self.s[i].release();
            return None;
        }
        let h = sha256(self.s[i].bytes());
        if let Some(j) = self.held(&h) {
            // Already held under another slot (the share it came from).
            self.s[i].release();
            self.s[j].fxpb = true;
            self.fxpb_gen = known.then_some(gen);
            return Some(j);
        }
        self.s[i].hash = h;
        self.s[i].state = SlotState::Held;
        self.s[i].fxpb = true;
        self.fxpb_gen = known.then_some(gen);
        self.note();
        Some(i)
    }

    /// Free complete blobs nobody used for [`IDLE_US`] (not pinned, not staged), unless a
    /// neighbour is being served.
    pub fn sweep(&mut self, now_us: i64, serving: bool) {
        if serving {
            return;
        }
        for s in self.s.iter_mut() {
            if s.state == SlotState::Held && !s.pinned && now_us - s.used_us >= IDLE_US {
                s.release();
                self.stats.freed += 1;
            }
        }
        self.note();
    }

    pub fn free_all(&mut self) {
        for s in self.s.iter_mut() {
            s.release();
        }
        self.note();
    }
}

impl Default for Slots {
    fn default() -> Self {
        Self::new()
    }
}

impl BlobStore for Slots {
    fn find(&mut self, id: &BlobId) -> Option<&[u8]> {
        let now = self.now_us;
        let s = self.s.iter_mut().find(|s| matches!(s.state, SlotState::Held | SlotState::Staged) && id_of(&s.hash) == *id)?;
        s.used_us = now;
        Some(s.bytes())
    }

    fn has(&mut self, hash: &Hash, size: usize) -> bool {
        if let Some(i) = self.held(hash).filter(|&i| self.s[i].len == size) {
            self.s[i].used_us = self.now_us;
            return true;
        }
        // The persisted effect, when it is that blob (only read when the sizes match).
        let n = unsafe { lm_mesh_effect_file(core::ptr::null_mut(), 0) } as usize;
        if n != size {
            return false;
        }
        match self.load_fxpb() {
            Some(i) if self.s[i].hash == *hash => {
                self.stats.fxpb_hits += 1;
                true
            }
            Some(i) => {
                if !self.s[i].pinned && self.s[i].state == SlotState::Held {
                    self.s[i].release();
                    self.note();
                }
                false
            }
            None => false,
        }
    }

    fn begin(&mut self, hash: &Hash, size: usize) -> bool {
        for s in self.s.iter_mut().filter(|s| s.state == SlotState::Rx) {
            s.release();
        }
        let Some(i) = self.alloc(size) else { return false };
        self.s[i].hash = *hash;
        self.note();
        true
    }

    fn rx(&mut self) -> Option<&mut [u8]> {
        let s = self.s.iter_mut().find(|s| s.state == SlotState::Rx)?;
        // SAFETY: the receive slot owns `len` bytes.
        Some(unsafe { core::slice::from_raw_parts_mut(s.ptr, s.len) })
    }

    fn finish(&mut self, hash: &Hash, ok: bool) {
        let now = self.now_us;
        if let Some(s) = self.s.iter_mut().find(|s| s.state == SlotState::Rx) {
            if ok && s.hash == *hash {
                s.state = SlotState::Held;
                s.used_us = now;
            } else {
                s.release();
            }
        }
        self.note();
    }
}

/// What the tick reported for the firmware to do after it (on loopTask's stack).
#[derive(Clone, Copy, Default)]
pub struct Work {
    pub scene: Option<(NodeId, SceneMsg)>,
    pub fetched: Option<(u32, usize, usize)>,
    pub catch_up: Option<NodeId>,
}

/// The gateway's share in progress.
#[derive(Clone, Copy)]
pub struct Share {
    pub op: u32,
    pub hash: Hash,
    pub len: usize,
    pub lead_ms: u32,
    /// The caller's switch time on the show clock ("mesh_cue"), instead of `lead_ms`.
    pub at: Option<u32>,
    pub timeout_us: i64,
    pub started_us: i64,
    /// To the whole mesh: a change of the group's look (false: some fixtures' own, or a
    /// store share, which changes no look).
    pub group: bool,
    /// The gateway switches too (false: `skip_gateway`, the app loaded it here already, or a
    /// store share, which the gateway stored when it started it).
    pub local: bool,
}

/// A cue on the gateway ("mesh_cue"): the blob its targets fetched (pinned until the
/// share that switches to it, or [`HELD_US`]).
#[derive(Clone, Copy)]
pub struct Held {
    pub hash: Hash,
    pub targets: Targets,
    pub since_us: i64,
}

/// What a gateway does with a `mesh_send{inner: submit_effect}` ([`plan`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Plan {
    /// `hold`: fetch everywhere, load nothing (a cue).
    Hold,
    /// The cued blob, to the same targets, with `apply_at`: switch at that time, no fetch.
    ApplyHeld(u32),
    /// Fetch, then switch at the caller's time (Some) or `lead_ms` after the fetch (None).
    Distribute(Option<u32>),
}

/// The share `hold` / `apply_at` asks for, given the cue held here.
pub fn plan(held: Option<(Hash, Targets)>, hash: &Hash, targets: Targets, hold: bool, apply_at: Option<u32>) -> Plan {
    if hold {
        return Plan::Hold;
    }
    match apply_at {
        Some(at) if held.is_some_and(|(h, t)| h == *hash && t == targets) => Plan::ApplyHeld(at),
        at => Plan::Distribute(at),
    }
}

/// How long a share with a caller's `apply_at` may fetch: until shortly before that time
/// (the switch scene has to reach every member first), at least 200 ms, at most `fetch_us`.
/// `now_show_ms`: now on the show clock (None: no show clock here).
pub fn fetch_until(fetch_us: i64, apply_at: u32, now_show_ms: Option<i64>) -> i64 {
    match now_show_ms {
        Some(now) => ((i64::from(apply_at) - now - 150) * 1000).clamp(200_000, fetch_us),
        None => fetch_us,
    }
}

/// Frames a scene dispatches (an effect and a state blob's few frames).
pub const DQ: usize = 8;

/// How a scene's dispatches end: its log line and its answer to the gateway.
#[derive(Clone, Copy)]
pub struct DqEnd {
    pub origin: NodeId,
    pub op: u32,
    pub reply: bool,
    pub staged: bool,
    pub late: bool,
    pub catch_up: bool,
    pub skipped: u8,
    pub fetch_ms: i64,
    pub heap_min: u32,
    pub status: Status,
    pub code: u16,
    /// The arm the answer reports (submit_effect, or submit_module for a group module).
    pub arm: u8,
    /// The scene's apply_at as the mesh ms it lands at (0: now / unknown), for the
    /// telemetry's load source (#1424).
    pub apply_at_ms: u32,
}

/// A group module share on the gateway (docs/design/led-groups.md §5.2): its blob stays
/// pinned (members fetch it from here) until every target answered or `until_us`.
#[derive(Clone, Copy)]
pub struct ModShare {
    pub op: u32,
    pub hash: Hash,
    pub want_reply: bool,
    pub until_us: i64,
}

#[derive(Clone, Copy, Default)]
pub struct BlobState {
    /// Frames to dispatch, taken by the transport on loopTask's stack (`ns_mesh_take_dispatch`:
    /// the same path as relayed control, so the dispatch never runs under these frames),
    /// and what to do when the last one is done.
    pub dq: [(usize, u32); DQ],
    pub dq_n: u8,
    pub dq_i: u8,
    pub dq_end: Option<DqEnd>,
    pub work: Work,
    pub share: Option<Share>,
    /// A cue waiting for its switch ("mesh_cue").
    pub held: Option<Held>,
    /// A group module share in progress (one at a time: a member holds one scene).
    pub module: Option<ModShare>,
    pub modules_sent: u32,
    /// The op ids of shares' second phases (their results queue catch-ups for failures).
    pub share_ops: [u32; 2],
    /// The lowest free heap seen while a blob was in flight, and since when one was.
    pub heap_min: u32,
    pub fetch_since: Option<i64>,
    /// The op ([`op_key`]) of the scene this member heard of last, and when (esp_timer us).
    pub op_since: Option<(u32, i64)>,
    pub applied: u32,
    pub staged: u32,
    pub loaded: u32,
    pub refused: u32,
    pub catchups_sent: u32,
    /// The queued frames are a kiosk visitor's play (D-720): gated as one.
    pub dq_visitor: bool,
    /// The catch-up ordering rule ([`LocalLook`]): the record (read from flash once), the
    /// fx.pb write counter it was last checked at, when that was tried, the effect the mesh
    /// last applied here, and the catch-ups that left a newer local look showing.
    pub look: Option<LocalLook>,
    pub look_read: bool,
    pub look_gen: Option<u32>,
    pub look_tried_us: i64,
    /// The last synced mesh second + 1 this run saw (a record made without synced time
    /// came after it: [`LocalLook::observe`]).
    pub look_floor_s: u32,
    /// fx.pb couldn't be read on the last try (no heap): the next try waits LOOK_POLL_US.
    pub look_unread: bool,
    /// Mesh time was known at the last look ([`first_sync`] when it becomes so).
    pub look_synced: bool,
    /// The record's effect was loaded then, while mesh time was unknown (0: not so).
    pub look_unsynced_us: i64,
    /// The record's times as read from the flash, not judged against mesh time yet: that waits
    /// until mesh time is shared with another lamp ([`judge_kept_times`], #2401).
    pub look_pending: bool,
    /// The effect the mesh last applied here for the whole group: when fx.pb turns into it,
    /// it is the group's look, not this fixture's own.
    pub mesh_fx: Option<MeshFx>,
    /// A relayed control for the whole mesh that changes the effect without naming its bytes
    /// (load_stored_effect, set_effect) came then (ms, wrapping, never 0;
    /// 0: none): the next effect is the group's.
    pub group_ctl_ms: u32,
    /// A scene cued for the whole mesh, until the player took it: (when, ms; the change's
    /// mesh second).
    pub group_scene: Option<(u32, u32)>,
    /// The last change of the group's look known here.
    pub group: GroupLook,
    pub catchups_kept: u32,
    /// Catch-ups not sent: the gateway shows its own effect, not the group's.
    pub catchups_own: u32,
    /// A catch-up waiting for fx.pb to be known (its op, since when), and how many timed out.
    pub catchup_wait: Option<(u32, i64)>,
    pub catchups_waited_out: u32,
}

impl BlobState {
    pub fn new() -> BlobState {
        BlobState { heap_min: u32::MAX, ..Default::default() }
    }
}

/// A two-phase share's fetch and its switch are one op (`MeshStack::distribute` sets the top
/// bit of the fetch's).
fn op_key(op: u32) -> u32 {
    op & 0x7fff_ffff
}

/// When this member first heard of `op` (its fetch included); now, if this is the first time.
fn heard_of(m: &mut Mesh, op: u32, now_us: i64) -> i64 {
    match m.bs.op_since {
        Some((k, t)) if k == op_key(op) => t,
        _ => {
            m.bs.op_since = Some((op_key(op), now_us));
            now_us
        }
    }
}

/// Whether this fixture's user chose something for the deck `frame` (a submit_effect) loads
/// onto after `since_us`: what they chose stays.
fn user_chose_since(frame: &[u8], since_us: i64) -> bool {
    let deck = submit_field(frame, 4).map_or(0, |(v, _)| v).min(1) as u32;
    unsafe { lm_mesh_user_chose_since(deck, since_us) }
}

/// The share of slot `i` is not loaded here, the user chose something newer: the group's look
/// is the share's all the same, since `change_s` (None: now).
#[inline(never)]
fn passed_over(m: &mut Mesh, i: usize, group: bool, change_s: Option<u32>, now_us: i64) {
    m.log(format_args!("[mesh] share not loaded: a newer choice was made here"));
    if group && submit_field(m.blobs.s[i].bytes(), 4).map_or(0, |(v, _)| v) != 1 {
        let g = GroupLook { id: GroupLook::id_of(m.blobs.s[i].bytes()), at_s: change_s.unwrap_or_else(|| look_now_s(m, now_us)) };
        set_group(m, g);
    }
}

fn reply(m: &mut Mesh, origin: NodeId, op: u32, status: Status, code: u16, a: u8) {
    let _ = m.stack.reply(origin, &ReplyMsg { op_id: op, status, arm: a, code });
}

/// A scene whose blobs are all held (member): apply it.
// Out of line: its frame is not on the dispatch path's stack (loopTask's bound).
#[inline(never)]
fn apply_scene(m: &mut Mesh, origin: NodeId, msg: &SceneMsg, now_us: i64) {
    m.blobs.now_us = now_us;
    let since_us = heard_of(m, msg.op_id, now_us);
    let fetch_ms = m.bs.fetch_since.take().map_or(0, |t| (now_us - t) / 1000);
    let heap_min = core::mem::replace(&mut m.bs.heap_min, u32::MAX);
    let heap = unsafe { esp_get_free_heap_size() };
    if msg.flags & SceneMsg::APPLY == 0 {
        for (h, _) in msg.blobs() {
            if let Some(i) = m.blobs.held(h) {
                m.blobs.s[i].used_us = now_us;
            }
        }
        let _ = heap;
        m.log(format_args!("[mesh] scene have op={:x} fetch_ms={fetch_ms} heap_min={heap_min}", msg.op_id));
        if msg.want_reply() {
            reply(m, origin, msg.op_id, Status::Ok, 0, arm::SUBMIT_EFFECT as u8);
        }
        return;
    }
    // A kiosk visitor's own effect (D-720): loaded now, through this lamp's kiosk gate,
    // never staged or stored, never a catch-up's look; refused by a kiosk that does not take
    // a visitor's play.
    let visitor = msg.flags & SceneMsg::VISITOR != 0;
    if visitor && !unsafe { crate::mesh_gw::lm_kiosk_mesh_visitor_ok() } {
        m.bs.refused += 1;
        if msg.want_reply() {
            reply(m, origin, msg.op_id, Status::Refused, 0, arm::SUBMIT_EFFECT as u8);
        }
        return;
    }
    m.bs.dq_visitor = visitor;
    let catch_up = msg.flags & SceneMsg::CATCH_UP != 0 && !visitor;
    // A catch-up's change time later than now is from before a power cut to every lamp: the
    // gateway's kept times wait up to FRESH_S to be judged (#2401). Unknown, not newer than all.
    let change_at = match look_now_s(m, now_us) {
        n if catch_up && n != 0 && msg.apply_at > n.saturating_add(CLOCK_SLACK_S) => 0,
        _ => msg.apply_at,
    };
    if msg.flags & SceneMsg::CATCH_UP != 0 && msg.flags & SceneMsg::GROUP != 0 && msg.n == 1 {
        // The group's scene (its frames alone): this lamp's own entry loads from it.
        m.bs.group_scene = m.blobs.held(&msg.blobs[0].0).filter(|&i| client_arm(m.blobs.s[i].bytes()).is_none_or(|(a, _)| a != arm::SUBMIT_EFFECT)).map(|_| (((now_us / 1000) as u32).max(1), change_at));
    }
    if catch_up && keeps_group_look(m, msg) {
        m.bs.group_scene = None;
        m.bs.applied += 1;
        m.bs.catchups_kept += 1;
        let known = m.bs.group.at_s;
        m.log(format_args!("[mesh] scene apply op={:x} catch_up=1 kept the group's look (change_s={}, known {known})", msg.op_id, msg.apply_at));
        if msg.want_reply() {
            reply(m, origin, msg.op_id, Status::Ok, 0, arm::SUBMIT_EFFECT as u8);
        }
        return;
    }
    if catch_up && keeps_local_look(m, msg.apply_at) {
        // This fixture's own effect is newer than the gateway's look (loaded here at or
        // after that change): the catch-up leaves it, its uniforms and decks, showing.
        m.bs.applied += 1;
        m.bs.catchups_kept += 1;
        m.log(format_args!("[mesh] scene apply op={:x} catch_up=1 kept the local look (change_s={})", msg.op_id, msg.apply_at));
        if msg.want_reply() {
            reply(m, origin, msg.op_id, Status::Ok, 0, arm::SUBMIT_EFFECT as u8);
        }
        return;
    }
    if catch_up && keeps_known_look(m, msg) {
        m.bs.applied += 1;
        m.bs.catchups_kept += 1;
        m.log(format_args!("[mesh] scene apply op={:x} catch_up=1 kept this look: the gateway doesn't know when its own changed", msg.op_id));
        if msg.want_reply() {
            reply(m, origin, msg.op_id, Status::Ok, 0, arm::SUBMIT_EFFECT as u8);
        }
        return;
    }
    let now = msg.flags & SceneMsg::NOW != 0 || visitor;
    let (mut status, mut code) = (Status::Ok, 0u16);
    let (mut staged, mut late, mut skipped, mut frames) = (false, false, 0u8, 0);
    let mut answer_arm = arm::SUBMIT_EFFECT as u8;
    // A catch-up of the effect already showing is skipped (below): known by the record taken
    // off the current fx.pb as well as by a held copy of it.
    let shown = if catch_up { shown_hash(m) } else { None };
    for (h, _) in msg.blobs() {
        let Some(i) = m.blobs.held(h) else {
            status = Status::Failed;
            code = splanc_mesh::stack::SceneFail::NO_ROOM;
            continue;
        };
        let (ptr, len, fxpb) = (m.blobs.s[i].ptr, m.blobs.s[i].len, m.blobs.s[i].fxpb || shown == Some(*h));
        m.blobs.s[i].used_us = now_us;
        // SAFETY: the slot owns the bytes; nothing frees it during this call.
        let bytes = unsafe { core::slice::from_raw_parts(ptr as *const u8, len) };
        if visitor && client_arm(bytes).is_none_or(|(a, _)| a != arm::SUBMIT_EFFECT || is_store(bytes)) {
            // A visitor shares one effect program, nothing else.
            status = Status::Refused;
            continue;
        }
        if let Some(a) = client_arm(bytes).map(|(a, _)| a).filter(|&a| a == arm::SUBMIT_MODULE || a == arm::SUBMIT_DRIVER) {
            // A group module (LED groups) or a sensor driver: dispatched on arrival, never
            // staged; the dispatch's code (a module's 0xb020 stale / 0xb021 bad / 0xb022 too
            // large, a driver's load error) is the answer.
            answer_arm = a as u8;
            dq_push(m, ptr as *const u8, len);
            continue;
        }
        if is_store(bytes) {
            // "mesh_store": written to this member's effect store by the dispatch (on this
            // task, below render); nothing changes on a deck. A full store answers its code.
            dq_push(m, ptr as *const u8, len);
        } else if client_arm(bytes).is_some_and(|(a, _)| a == arm::SUBMIT_EFFECT) {
            if catch_up && fxpb && msg.flags & SceneMsg::GROUP != 0 {
                // It shows the group's look already: note that it is that, and since when.
                set_group(m, GroupLook { id: GroupLook::id_of(bytes), at_s: change_at });
            }
            if catch_up && (fxpb || unsafe { lm_loop_owns(ptr as *const u8, len) }) {
                skipped += 1;
                continue;
            }
            if !visitor && user_chose_since(bytes, since_us) {
                // (Answered ok: nothing failed.)
                let change_s = Some(m.stack.share_time(&m.blobs.s[i].hash)).filter(|&s| s != 0);
                passed_over(m, i, matches!(msg.targets, Targets::All) && !catch_up, change_s, now_us);
                skipped += 1;
                continue;
            }
            if !visitor && submit_field(bytes, 4).map_or(0, |(v, _)| v) != 1 {
                // A deck-A load from the mesh: when fx.pb turns into it, it is the group's
                // look, not this fixture's own ([`LocalLook::observe`]). One sent to some
                // fixtures only is their own (a catch-up is the group's, to one member).
                let all = matches!(msg.targets, Targets::All);
                m.bs.mesh_fx = (catch_up || all).then_some(MeshFx {
                    hash: m.blobs.s[i].hash,
                    change_s: if catch_up { Some(change_at) } else { Some(m.stack.share_time(&m.blobs.s[i].hash)).filter(|&s| s != 0) },
                    group: !catch_up || msg.flags & SceneMsg::GROUP != 0,
                });
            }
            if !now {
                let mut replaced: *const u8 = core::ptr::null();
                match unsafe { lm_mesh_stage(ptr, len as u32, msg.apply_at, since_us, &mut replaced) } {
                    1 => {
                        staged = true;
                        m.blobs.s[i].state = SlotState::Staged;
                        if let Some(j) = m.blobs.s.iter().position(|s| s.ptr as *const u8 == replaced && !replaced.is_null()) {
                            m.blobs.s[j].state = SlotState::Held;
                        }
                        m.bs.staged += 1;
                        continue;
                    }
                    0 => late = true,
                    _ => {
                        status = Status::Failed;
                        code = 0xb010;
                        continue;
                    }
                }
            }
            dq_push(m, ptr as *const u8, len);
        } else {
            // A state blob: its frames in order, each on the allow-list. A catch-up's leave
            // what shows to a loop running here (its run is the group's, already in force:
            // the group's look would replace the entry and pause the run as a manual change).
            for f in blob::frames(bytes) {
                if catch_up && unsafe { lm_loop_owns(f.as_ptr(), f.len()) } {
                    skipped += 1;
                    continue;
                }
                if relay_arm(f).is_ok() {
                    frames += 1;
                    dq_push(m, f.as_ptr(), f.len());
                }
            }
        }
    }
    m.bs.applied += 1;
    let _ = (frames, heap);
    // A catch-up's apply_at is when the gateway's look changed (mesh s + 1); a share's, the
    // mesh ms it lands at.
    let apply_at_ms = if catch_up { msg.apply_at.saturating_sub(1).saturating_mul(1000) } else { msg.apply_at };
    m.bs.dq_end = Some(DqEnd { origin, op: msg.op_id, reply: msg.want_reply(), staged, late, catch_up, skipped, fetch_ms, heap_min, status, code, arm: answer_arm, apply_at_ms });
    if m.bs.dq_i >= m.bs.dq_n {
        dq_finish(m);
    }
}

fn dq_push(m: &mut Mesh, p: *const u8, len: usize) {
    let n = m.bs.dq_n as usize;
    if n < DQ {
        m.bs.dq[n] = (p as usize, len as u32);
        m.bs.dq_n += 1;
    }
}

/// The scene's last dispatch is done: log it and answer the gateway.
fn dq_finish(m: &mut Mesh) {
    m.bs.dq_n = 0;
    m.bs.dq_i = 0;
    m.bs.dq_visitor = false;
    let Some(e) = m.bs.dq_end.take() else { return };
    if e.op == 0 {
        return;
    }
    let ok = (e.status == Status::Ok) as u8;
    // Loaded after its time (fetched late): OK, and the gateway hears it was late.
    let code = if e.status == Status::Ok && e.late { LATE } else { e.code };
    m.log(format_args!(
        "[mesh] scene apply op={:x} staged={} late={} catch_up={} skipped={} ok={ok} code={:x} fetch_ms={} heap_min={}",
        e.op, e.staged as u8, e.late as u8, e.catch_up as u8, e.skipped, code, e.fetch_ms, e.heap_min
    ));
    if e.reply {
        reply(m, e.origin, e.op, e.status, code, e.arm);
    }
}

/// The next frame a scene dispatches (the transport, on loopTask's stack): its bytes in
/// `*frame` / `*len`; 0 if none. Then [`ns_mesh_dispatch_done`].
#[no_mangle]
pub unsafe extern "C" fn ns_mesh_take_dispatch(m: *mut Mesh, frame: *mut *const u8, len: *mut u32) -> u32 {
    let m = &mut *m;
    if m.bs.dq_i >= m.bs.dq_n {
        return 0;
    }
    let (p, n) = m.bs.dq[m.bs.dq_i as usize];
    *frame = p as *const u8;
    *len = n;
    crate::mesh_gw::lm_kiosk_set_mesh_visitor(m.bs.dq_visitor);
    1
}

/// What the scene being dispatched is, for the telemetry's load source (#1424): 4 a
/// catch-up, 3 a share (telemetry_record.h LoadSource); its apply_at (mesh ms) in `*apply_at`.
#[no_mangle]
pub unsafe extern "C" fn ns_mesh_dispatch_kind(m: *mut Mesh, apply_at: *mut u32) -> u32 {
    let m = &*m;
    let Some(e) = m.bs.dq_end.as_ref() else { return 3 };
    *apply_at = e.apply_at_ms;
    if e.catch_up {
        4
    } else {
        3
    }
}

/// Deck A's look as the mesh last observed it, if that is still fx.pb as it is now.
pub fn current_look(m: &Mesh) -> Option<LocalLook> {
    let mut gen = 0u32;
    (unsafe { lm_mesh_fx_gen(&mut gen) } != 0 && m.bs.look_gen == Some(gen)).then_some(m.bs.look).flatten()
}

/// The frame [`ns_mesh_take_dispatch`] handed out was dispatched (`status` 0 ok, else `code`).
#[no_mangle]
pub unsafe extern "C" fn ns_mesh_dispatch_done(m: *mut Mesh, status: u32, code: u32) {
    let m = &mut *m;
    m.bs.dq_i += 1;
    if status != 0 {
        if let Some(e) = m.bs.dq_end.as_mut() {
            e.status = Status::Failed;
            e.code = code.min(0xffff) as u16;
        }
    }
    if m.bs.dq_i >= m.bs.dq_n {
        dq_finish(m);
    }
}

/// The gateway's second phase: every target has the blob (or the time ran out).
// Out of line: its frame is not on the dispatch path's stack (loopTask's bound).
#[inline(never)]
fn share_apply(m: &mut Mesh, op: u32, have: usize, of: usize, now_us: i64) {
    let Some(sh) = m.bs.share.take() else { return };
    // The caller's time ("mesh_cue"), else `lead_ms` from now.
    let at = sh.at.or_else(|| crate::mesh_gw::local_epoch_ms(m).map(|ep| (now_us / 1000 - ep + i64::from(sh.lead_ms)).clamp(0, u32::MAX as i64) as u32));
    let r = m.stack.distribute_apply(now_us, at, sh.timeout_us);
    if sh.group {
        m.bs.share_ops = [m.bs.share_ops[1], op];
    }
    let i = m.blobs.held(&sh.hash);
    if let Some(i) = i {
        m.blobs.s[i].pinned = false;
        if sh.group && !sh.local {
            // The app loaded it here itself (skip_gateway): the group's look all the same.
            group_changed(m, i);
        }
    }
    // This fixture switches on the same frame.
    let local = match i.filter(|_| sh.local) {
        Some(i) => stage_local(m, i, at, sh.group, sh.started_us, now_us),
        None => "none",
    };
    let ms = (now_us - sh.started_us) / 1000;
    let _ = r;
    m.log(format_args!("[mesh] gw share apply op={op:x} have={have}/{of} fetch_ms={ms} local={local} at={}", at.map_or(-1, i64::from)));
}

/// The gateway shared slot `i` with the whole mesh but doesn't load it from there: record the
/// group's change (`scene_s`).
#[inline(never)]
fn group_changed(m: &mut Mesh, i: usize) {
    if submit_field(m.blobs.s[i].bytes(), 4).is_some_and(|(v, _)| v == 1) {
        return; // (deck B: the look a lamp keeps is deck A's)
    }
    let g = GroupLook { id: GroupLook::id_of(m.blobs.s[i].bytes()), at_s: m.stack.scene_s };
    set_group(m, g);
}

/// The group's look changed to `g`: kept, and stored if there is a record to keep it with.
fn set_group(m: &mut Mesh, g: GroupLook) {
    let new = g.id != m.bs.group.id;
    m.bs.group = g;
    if new {
        store_record(m);
    }
}

/// A control (`arm`) for the whole mesh, applied here: an effect it loads is the group's.
pub fn note_group_control(m: &mut Mesh, a: u32, now_us: i64) {
    let ms = ((now_us / 1000) as u32).max(1);
    if a == arm::LOAD_STORED_EFFECT || a == arm::SET_EFFECT {
        m.bs.group_ctl_ms = ms;
    } else if a == arm::CUE_SCENE {
        m.bs.group_scene = Some((ms, look_now_s(m, now_us)));
    }
}

/// A scene's id for the group's record, from `lm_mesh_scene_cued`'s frames (u16 length + frame:
/// store_scene, then cue_scene{its id}): the cue's hash, the same on every lamp whichever
/// entry it shows. Not the stored scene's: storing an edit under the cue isn't a change of
/// what the group shows, and must not turn the group's scene into this lamp's own.
fn scene_id(frames: &[u8]) -> [u8; 8] {
    let store = frames.get(..2).map_or(0, |l| usize::from(u16::from_be_bytes([l[0], l[1]])));
    let mut id = [0u8; 8];
    id.copy_from_slice(&sha256(frames.get(2 + store..).unwrap_or(&[]))[..8]);
    id[7] |= splanc_mesh::look::LookMsg::SCENE;
    id
}

/// A scene was cued for the whole mesh: once the player took it, it is the group's look, not
/// the entry this lamp shows of it.
#[inline(never)]
fn group_scene_poll(m: &mut Mesh, now_us: i64) {
    let Some((ms, at_s)) = m.bs.group_scene else { return };
    let age = ((now_us / 1000) as u32).wrapping_sub(ms);
    if age < GROUP_SCENE_MS {
        return; // (not dispatched yet: the scene cued before is still there)
    }
    let mut st = [0u8; STATE_MAX];
    let n = unsafe { lm_mesh_scene_cued(st.as_mut_ptr(), STATE_MAX as u32) } as usize;
    if n > 0 {
        set_group(m, GroupLook { id: scene_id(&st[..n]), at_s });
    } else if age < GROUP_CTL_MS {
        return;
    }
    m.bs.group_scene = None;
}

/// The gateway, alone in its session, loads `inner` (an effect for the whole mesh) as the app
/// asked: the group's look.
pub fn lone_share(m: &mut Mesh, inner: &[u8]) {
    m.bs.mesh_fx = Some(MeshFx { hash: sha256(inner), change_s: Some(m.stack.scene_s), group: true });
}

/// The gateway loads its own copy (slot `i`) at `at` on the show clock (None, or passed:
/// now, through the dispatch queue). Returns what it did, for the log.
/// `since_us`: when the app asked for it.
fn stage_local(m: &mut Mesh, i: usize, at: Option<u32>, group: bool, since_us: i64, now_us: i64) -> &'static str {
    let (ptr, len) = (m.blobs.s[i].ptr, m.blobs.s[i].len);
    if user_chose_since(m.blobs.s[i].bytes(), since_us) {
        passed_over(m, i, group, Some(m.stack.scene_s), now_us);
        return "newer choice";
    }
    m.bs.mesh_fx = group.then_some(MeshFx { hash: m.blobs.s[i].hash, change_s: Some(m.stack.scene_s), group: true });
    let mut replaced: *const u8 = core::ptr::null();
    let st = match at {
        Some(at) => unsafe { lm_mesh_stage(ptr, len as u32, at, since_us, &mut replaced) },
        None => 0,
    };
    if st == 1 {
        m.blobs.s[i].state = SlotState::Staged;
        if let Some(j) = m.blobs.s.iter().position(|s| s.ptr as *const u8 == replaced && !replaced.is_null()) {
            m.blobs.s[j].state = SlotState::Held;
        }
        m.bs.staged += 1;
        "staged"
    } else {
        // Loaded now (no show clock, or its time passed): through the dispatch queue, no
        // answer to send.
        m.bs.dq_end = Some(DqEnd { origin: 0, op: 0, reply: false, staged: false, late: true, catch_up: false, skipped: 0, fetch_ms: 0, heap_min: 0, status: Status::Ok, code: 0, arm: arm::SUBMIT_EFFECT as u8, apply_at_ms: 0 });
        dq_push(m, ptr as *const u8, len);
        "now"
    }
}

/// A cue whose switch never came: let its blob go.
fn drop_held(m: &mut Mesh) {
    if let Some(h) = m.bs.held.take() {
        if let Some(i) = m.blobs.held(&h.hash) {
            m.blobs.s[i].pinned = false;
        }
    }
}

/// Between two tries of a catch-up that could not go out whole; from the [`CATCH_UP_TRIES`]th on
/// (an effect file that can't be read, say) the longer one.
const CATCH_UP_AGAIN_US: i64 = 1_000_000;
const CATCH_UP_SLOW_US: i64 = 30_000_000;
const CATCH_UP_TRIES: u8 = 30;

/// A member synced with the session after the look changed: send it the current scene. Whole or
/// not at all: without the effect the member would keep its old one and still count as up to date.
fn catch_up(m: &mut Mesh, node: NodeId, now_us: i64) {
    if try_catch_up(m, node, now_us) {
        m.stack.catchup_after = OptUs::NONE;
        m.stack.catchup_fails = 0;
        return;
    }
    let slow = m.stack.catchup_fails >= CATCH_UP_TRIES - 1;
    m.stack.catch_up_later(node, now_us + if slow { CATCH_UP_SLOW_US } else { CATCH_UP_AGAIN_US });
    let fails = m.stack.catchup_fails;
    if fails == 1 || fails == CATCH_UP_TRIES {
        m.log(format_args!("[mesh] gw catch-up node={node:04x} waits: can't go out whole (tries={fails})"));
    }
}

/// False: not now (no memory for a copy, or no room in the outbox).
// Out of line: its frame is not on the dispatch path's stack (loopTask's bound).
#[inline(never)]
fn try_catch_up(m: &mut Mesh, node: NodeId, now_us: i64) -> bool {
    let Some(conn) = m.stack.signing_conn() else { return true };
    m.blobs.now_us = now_us;
    let mut blobs: [(Hash, u16); blob::SCENE_BLOBS] = [([0; 32], 0); blob::SCENE_BLOBS];
    let mut n = 0;
    let mut st = [0u8; STATE_MAX];
    // A scene is cued (mesh-messaging.md §4): the member gets the scene and the cue, and
    // shows its own entry, not this gateway's look.
    let cued = unsafe { lm_mesh_scene_cued(st.as_mut_ptr(), STATE_MAX as u32) } as usize;
    if cued > 0 {
        if m.bs.group.known() && scene_id(&st[..cued]) != m.bs.group.id {
            own_look(m, node);
            return true;
        }
        let Some(i) = m.blobs.put(&st[..cued], false) else { return false };
        blobs[n] = (m.blobs.s[i].hash, m.blobs.s[i].len as u16);
        n += 1;
        return send_catch_up(m, conn, node, &blobs[..n], now_us);
    }
    if let Some(i) = m.blobs.load_fxpb() {
        if m.bs.group.known() && GroupLook::id_of(m.blobs.s[i].bytes()) != m.bs.group.id {
            // This fixture was given its own effect since: it can't hand out the group's, and
            // must not pass its own off as that.
            own_look(m, node);
            return true;
        }
        blobs[n] = (m.blobs.s[i].hash, m.blobs.s[i].len as u16);
        n += 1;
    } else {
        // There is one, and only the memory for it is missing (one too big for the mesh, or none
        // at all, stays out).
        let len = unsafe { lm_mesh_effect_file(core::ptr::null_mut(), 0) } as usize;
        if (1..=blob::BLOB_MAX).contains(&len) || unsafe { lm_mesh_effect_unread() } != 0 {
            return false;
        }
    }
    // Deck B's effect (D-465), before the state blob that sets its uniforms and the crossfade.
    let mut bl = 0u32;
    let b = unsafe { lm_mesh_deckb_frame(&mut bl) };
    if !b.is_null() && bl > 0 {
        // SAFETY: main.cpp's copy, valid until the next handled message (this is loopTask).
        let frame = unsafe { core::slice::from_raw_parts(b, bl as usize) };
        let Some(i) = m.blobs.put(frame, false) else { return false };
        blobs[n] = (m.blobs.s[i].hash, m.blobs.s[i].len as u16);
        n += 1;
    }
    let k = unsafe { lm_mesh_scene_frames(st.as_mut_ptr(), STATE_MAX as u32) };
    if k > 0 {
        let Some(i) = m.blobs.put(&st[..k as usize], false) else { return false };
        blobs[n] = (m.blobs.s[i].hash, m.blobs.s[i].len as u16);
        n += 1;
    }
    send_catch_up(m, conn, node, &blobs[..n], now_us)
}

/// No catch-up for `node`: this gateway shows its own look, not the group's.
fn own_look(m: &mut Mesh, node: NodeId) {
    m.bs.catchups_own += 1;
    m.log(format_args!("[mesh] gw catch-up node={node:04x} not sent: this lamp shows its own effect"));
}

/// A catch-up's flags: it says it is the group's look only when this gateway knows that.
fn catch_up_flags(g: &GroupLook) -> u8 {
    SceneMsg::APPLY | SceneMsg::NOW | SceneMsg::CATCH_UP | SceneMsg::WANT_REPLY | if g.known() { SceneMsg::GROUP } else { 0 }
}

/// When the look this gateway hands out last changed (mesh seconds + 1, 0 unknown). No scene
/// seen since the start and no group look known (a record of 1.19.x): its own effect's time from
/// the record, not 0, which a 1.19.x member takes as newer than its own choice.
fn catch_up_time(m: &Mesh) -> u32 {
    if m.bs.group.known() {
        m.bs.group.at_s
    } else if m.stack.scene_s != 0 {
        m.stack.scene_s
    } else if m.bs.look_synced {
        // Later than now: from before the mesh's clock started again, and not judged yet
        // (judge_kept_times waits up to FRESH_S).
        let latest = look_now_s(m, m.blobs.now_us).saturating_add(CLOCK_SLACK_S);
        m.bs.look.filter(|l| l.at_s <= latest).map_or(0, |l| l.at_s)
    } else {
        0
    }
}

/// Send `node` the catch-up of `blobs` (the gateway's look, or the cued scene). False: the outbox
/// is full.
fn send_catch_up(m: &mut Mesh, conn: usize, node: NodeId, blobs: &[(Hash, u16)], now_us: i64) -> bool {
    let n = blobs.len();
    let Some(t) = Targets::nodes(&[node]) else { return true };
    // The show epoch first: a member that just rebooted has none yet, and the scene's
    // `shared state` restore measures its lag on the show clock.
    m.stack.announce_epoch_to(now_us, node);
    let flags = catch_up_flags(&m.bs.group);
    let op = CATCH_UP_OP | u32::from(node);
    // `apply_at` of a catch-up (NOW: no switch time): when the look changed, for the
    // member's ordering rule (LocalLook; older members ignore it).
    // (The effect's: a brightness move for everyone since doesn't make the group's effect
    // newer than one the member was given in between.)
    let change_s = catch_up_time(m);
    let Some(msg) = SceneMsg::new(op, flags, change_s, t, blobs) else { return true };
    // (Any other refusal: the member or the session is gone; it gets one when it is back.)
    if m.stack.share(now_us, conn, &msg, 20_000_000) == Err(SendError::QueueFull) {
        return false;
    }
    m.bs.catchups_sent += 1;
    m.log(format_args!("[mesh] gw catch-up node={node:04x} blobs={n}"));
    true
}

/// Catch-up ops (their results are not pushed to the app). Outside the 28 bits apps and agents
/// number their commands with: 0x0c.. was in them, and 1 command in 16 got no answer.
pub const CATCH_UP_OP: u32 = 0x8c00_0000;

/// After each tick, on loopTask's stack: the staged load's outcome, scenes to apply, the
/// gateway's second phase and catch-ups, idle blobs freed.
pub unsafe fn after_tick(m: &mut Mesh, now_us: i64) {
    m.blobs.now_us = now_us;
    staged_poll(m, now_us);
    if let Some((op, _)) = m.stack.scene_pending() {
        heard_of(m, op, now_us);
    }
    if m.stack.blobs.fetching().is_some() {
        m.bs.fetch_since.get_or_insert(now_us);
        m.bs.heap_min = m.bs.heap_min.min(esp_get_free_heap_size());
    }
    // Each step out of line: this frame stays small (the dispatch below them is deep:
    // loopTask's stack bound).
    if let Some((op, have, of)) = m.bs.work.fetched.take() {
        share_apply(m, op, have, of, now_us);
    }
    observe_look(m, now_us, false);
    group_scene_poll(m, now_us);
    announce_look(m);
    if m.bs.work.scene.is_some() {
        scene_work(m, now_us);
    }
    if let Some(node) = m.bs.work.catch_up.take() {
        catch_up(m, node, now_us);
    }
    if let Some(ms) = m.bs.module {
        if now_us >= ms.until_us || (ms.want_reply && !m.stack.fanout.has_op(ms.op)) {
            module_done(m, ms);
        }
    }
    if m.bs.held.is_some_and(|h| now_us - h.since_us >= HELD_US) {
        drop_held(m);
        m.log(format_args!("[mesh] gw cue expired (no switch)"));
    }
    let serving = m.stack.blobs.serving();
    m.blobs.sweep(now_us, serving);
}

/// Keep the [`LocalLook`] record in step with fx.pb: when its write counter moved (or at
/// the first pass), hash the frame and record where it came from (persisted on a change).
/// `force`: check now, not at most once per [`LOOK_POLL_US`] while the counter is unknown.
// Out of line: its frame (and the read of fx.pb) stays off the dispatch path's stack.
#[inline(never)]
fn observe_look(m: &mut Mesh, now_us: i64, force: bool) {
    let s = look_now_s(m, now_us);
    if s != 0 {
        m.bs.look_floor_s = s;
    }
    if !m.bs.look_read {
        m.bs.look_read = true;
        let mut b = [0u8; RECORD_LEN];
        let n = unsafe { lm_mesh_look_load(b.as_mut_ptr(), b.len() as u32) } as usize;
        (m.bs.look, m.bs.group) = decode_record(&b[..n.min(RECORD_LEN)]);
        m.bs.look_pending = m.bs.look.is_some_and(|l| l.at_s != 0) || m.bs.group.at_s != 0;
    }
    let jump_s = core::mem::take(&mut m.stack.look_jump_s);
    if jump_s != 0 {
        clock_moved(m, jump_s, s);
    }
    if s == 0 {
        m.bs.look_synced = false;
    } else if !m.bs.look_synced {
        m.bs.look_synced = true;
        first_sync(m, s, now_us);
    }
    if m.bs.look_pending && s >= FRESH_S && look_time_shared(m) {
        judge_kept_times(m, s);
    }
    let mut gen = 0u32;
    let known = unsafe { lm_mesh_fx_gen(&mut gen) } != 0;
    if known && m.bs.look_gen == Some(gen) {
        return;
    }
    if !force && (!known || m.bs.look_unread) && now_us - m.bs.look_tried_us < LOOK_POLL_US {
        return;
    }
    m.bs.look_tried_us = now_us;
    if !known {
        return;
    }
    m.bs.look_unread = false;
    m.blobs.now_us = now_us;
    let group0 = m.bs.group;
    let n = unsafe { lm_mesh_effect_file(core::ptr::null_mut(), 0) } as usize;
    let rec = if n == 0 {
        if unsafe { lm_mesh_effect_unread() } != 0 {
            // Not readable now (no heap): no effect is NOT what that says, and dropping the
            // record would lose the ordering rule's time for the effect still showing. Again
            // in LOOK_POLL_US, not every tick (short of memory, each try costs the loop).
            m.bs.look_unread = true;
            return;
        }
        None
    } else {
        // Not readable as a blob now (no heap, too big): try again next time it moves.
        // Hashed off the file in pieces: no copy of it on the heap (a 4 KB copy wanted a heap
        // block that 560+560 with the mesh on didn't have). Unreadable now (it changed under the
        // read): again after LOOK_POLL_US.
        let Some(hash) = m.blobs.fxpb_hash(n) else {
            m.bs.look_unread = true; // (as above: again in LOOK_POLL_US)
            return;
        };
        let now_s = look_now_s(m, now_us);
        let ctl_ms = m.bs.group_ctl_ms;
        let by_ctl = ctl_ms != 0 && ((now_us / 1000) as u32).wrapping_sub(ctl_ms) < GROUP_CTL_MS;
        let mesh = m.bs.mesh_fx.filter(|f| f.hash == hash).or(by_ctl.then_some(MeshFx { hash, change_s: None, group: true }));
        // The group's id wants the frame's bytes: the shared blob still held, else a copy. Before
        // either mark is used up: when no copy can be had now (no heap), the retry must still
        // know the effect came from the mesh, or it would be recorded as this lamp's own.
        let group_id = match mesh.filter(|f| f.group) {
            None => None,
            Some(_) => {
                let held = m.blobs.s.iter().position(|s| s.hash == hash && matches!(s.state, SlotState::Held | SlotState::Staged));
                let Some(i) = held.or_else(|| m.blobs.load_fxpb()) else {
                    m.bs.look_unread = true;
                    return;
                };
                Some(GroupLook::id_of(m.blobs.s[i].bytes()))
            }
        };
        m.bs.group_ctl_ms = 0;
        if m.bs.mesh_fx.is_some_and(|f| f.hash == hash) {
            // Used once: the same effect loaded here directly later is this fixture's own.
            // (Not by another effect: a load just before the share's switch comes first.)
            m.bs.mesh_fx = None;
        }
        // The effect it shows already, now for the whole group: no longer its own.
        let prev = m.bs.look.filter(|p| mesh.is_none() || p.hash != hash || !p.local);
        // The first look at fx.pb since the start (or since the mesh came on): the record counts
        // only if it names this very effect (#1991: it went down with it as a pair). One that
        // names another is removed, and the effect found on the flash gets no time: nobody knows
        // when it came, so it never wins against the group's look (keeps: a catch-up applies),
        // even with mesh time already synced. A load from here on gets its time as before.
        let first = m.bs.look_gen.is_none();
        let found = first && mesh.is_none() && prev.is_none_or(|p| p.hash != hash);
        let rec = if found {
            if prev.is_some() {
                m.log(format_args!("[mesh] look record names another effect: removed (no time for the effect found)"));
            }
            LocalLook { hash, local: true, at_s: 0 }
        } else {
            LocalLook::observe(prev, hash, mesh.map(|f| f.hash), now_s, m.bs.look_floor_s.max(m.bs.look.map_or(0, |p| p.at_s)))
        };
        // (An effect only found at the start was not picked before the sync: it stays without time.)
        m.bs.look_unsynced_us = if now_s == 0 && !found && m.bs.look != Some(rec) { now_us.max(1) } else { 0 };
        if let (Some(f), Some(id)) = (mesh.filter(|f| f.group), group_id) {
            m.bs.group = GroupLook { id, at_s: f.change_s.unwrap_or(if now_s != 0 { now_s } else { rec.at_s }) };
        }
        Some(rec)
    };
    m.bs.look_gen = Some(gen);
    if rec == m.bs.look && m.bs.group == group0 && unsafe { lm_mesh_effect_held() } == 0 {
        return;
    }
    m.bs.look = rec;
    if m.bs.look_pending {
        // A change here: what stays of the kept times is judged now, on this lamp's own time (a
        // new time is on it already and stays), not when another lamp's is shared.
        let now_s = look_now_s(m, now_us);
        if now_s != 0 {
            judge_kept_times(m, now_s);
        }
    }
    let rec = m.bs.look;
    let ok = match rec {
        Some(r) => {
            let b = encode_record(&r, &m.bs.group);
            unsafe { lm_mesh_look_store(b.as_ptr(), b.len() as u32) }
        }
        None => unsafe { lm_mesh_look_store(core::ptr::null(), 0) },
    };
    if let Some(r) = rec {
        m.log(format_args!("[mesh] look {} at_s={} stored={ok}", if r.local { "local" } else { "mesh" }, r.at_s));
    }
}

/// Mesh time is known (again) at `s`. An effect loaded here while mesh time was unknown gets
/// its time now, by how long ago that was. The other times are judged ([`judge_kept_times`])
/// now, unless they are still the ones read from the flash at the start: those wait until mesh
/// time is shared with another lamp.
#[inline(never)]
fn first_sync(m: &mut Mesh, s: u32, now_us: i64) {
    let since = core::mem::take(&mut m.bs.look_unsynced_us);
    if since != 0 {
        if let Some(l) = m.bs.look.as_mut() {
            let age_s = ((now_us - since) / 1_000_000).clamp(0, i64::from(u32::MAX)) as u32;
            l.at_s = s.saturating_sub(age_s).max(1);
            let at_s = l.at_s;
            store_record(m);
            m.log(format_args!("[mesh] look dated at sync s={s}: {at_s}"));
        }
    }
    if !m.bs.look_pending {
        judge_kept_times(m, s);
    }
}

/// Put the record's times right against mesh time `s`.
///
/// It starts near 0 again when every lamp lost power, while the records keep their old, large
/// times: an effect from before would count as newer than every change for weeks. A time later
/// than now is from before that: unknown (0). An earlier one needs nothing: every change from
/// now on is later anyway.
///
/// The times read from the flash at the start are judged only once mesh time is shared with
/// another lamp, or when this lamp changes its look (#2401). A lamp that restarts beside a running
/// group may found a time of its own near 0 first, for the seconds until the link comes up:
/// judged against that, every kept time would count as later than now, and the group would send
/// this lamp its older look in place of a newer one the lamp knows. On the group's time, they are
/// what they were. A lone lamp's own time is never the reference: what it keeps came from the mesh
/// it meets, and it steps to that mesh's time unmoved
/// ([`splanc_mesh::meshtime::MeshTime::take_yielded`]).
#[inline(never)]
fn judge_kept_times(m: &mut Mesh, s: u32) {
    m.bs.look_pending = false;
    let (look0, group0) = (m.bs.look, m.bs.group);
    let old = |t: u32| if t > s.saturating_add(CLOCK_SLACK_S) { 0 } else { t };
    if let Some(l) = m.bs.look.as_mut() {
        l.at_s = old(l.at_s);
    }
    m.bs.group.at_s = old(m.bs.group.at_s);
    let (look1, group1) = (m.bs.look, m.bs.group);
    if (look1, group1) != (look0, group0) {
        store_record(m);
        m.log(format_args!("[mesh] look times at sync s={s}: look {} -> {} group {} -> {}", look0.map_or(0, |l| l.at_s), look1.map_or(0, |l| l.at_s), group0.at_s, group1.at_s));
    }
    if m.stack.scene_s == 0 {
        m.stack.scene_s = m.bs.group.at_s;
    }
}

/// Mesh time is shared with another lamp ([`judge_kept_times`]). Host tests set it.
fn look_time_shared(m: &Mesh) -> bool {
    #[cfg(test)]
    {
        let _ = m;
        crate::test_fx::SHARED.with(|c| c.get())
    }
    #[cfg(not(test))]
    m.stack.time_from_peers()
}

/// This group of lamps took over another's running time, `jump_s` seconds from its own: the change
/// times kept here were made in the old one. Moved along, they still say how long ago a change
/// was; as they are, an old change could count as newer than every one of the other group's.
#[inline(never)]
fn clock_moved(m: &mut Mesh, jump_s: i32, s: u32) {
    use splanc_mesh::look::LookMsg;
    // Times still as read from the flash were never on this lamp's time: they stay as they are
    // (judge_kept_times), whatever the clock reports.
    if !m.bs.look_pending {
        if let Some(l) = m.bs.look.as_mut() {
            l.at_s = LookMsg::moved(l.at_s, jump_s);
        }
        m.bs.group.at_s = LookMsg::moved(m.bs.group.at_s, jump_s);
    }
    if s == 0 {
        m.bs.look_floor_s = LookMsg::moved(m.bs.look_floor_s, jump_s);
    }
    if let Some(t) = m.bs.mesh_fx.as_mut().and_then(|f| f.change_s.as_mut()) {
        *t = LookMsg::moved(*t, jump_s);
    }
    store_record(m);
    m.log(format_args!("[mesh] look times moved by {jump_s} s"));
}

fn store_record(m: &Mesh) -> u32 {
    let Some(l) = m.bs.look else { return 0 };
    let b = encode_record(&l, &m.bs.group);
    unsafe { lm_mesh_look_store(b.as_ptr(), b.len() as u32) }
}

/// What this lamp announces ([`splanc_mesh::look`]).
fn announce_look(m: &mut Mesh) {
    let own_s = m.bs.look.filter(|l| l.local).map_or(0, |l| l.at_s);
    m.stack.look = splanc_mesh::look::LookMsg { id: m.bs.group.id, at_s: m.bs.group.at_s, own_s };
}

/// Mesh seconds + 1 on synced mesh time, else 0 (a [`LocalLook`]'s `at_s`). Host tests set it.
fn look_now_s(m: &Mesh, now_us: i64) -> u32 {
    #[cfg(test)]
    if let Some(s) = crate::test_fx::MESH_S.with(|c| c.get()) {
        return s;
    }
    m.stack.synced_mesh_s(now_us).map_or(0, |t| t.saturating_add(1))
}

/// The catch-up ordering rule on this member ([`LocalLook::keeps`]), for a catch-up of the
/// look changed at `change_s`, against fx.pb as it is now.
fn keeps_local_look(m: &mut Mesh, change_s: u32) -> bool {
    let now = m.blobs.now_us;
    observe_look(m, now, true);
    LocalLook::keeps(m.bs.look, shown_hash(m), change_s)
}

/// The hash of the effect fx.pb holds, from the record when it was taken off the current fx.pb
/// (fx.pb is hashed in pieces now, with no held copy marked `fxpb`).
fn shown_hash(m: &Mesh) -> Option<Hash> {
    let mut gen = 0u32;
    (unsafe { lm_mesh_fx_gen(&mut gen) } != 0 && m.bs.look_gen == Some(gen)).then_some(m.bs.look).flatten().map(|r| r.hash)
}

/// A catch-up of the group's look must not undo a later change this lamp knows: the gateway
/// missed that one ([`splanc_mesh::look`], the other way round). Nor does one stamped later
/// than now count: its gateway is on another mesh time, as two parts of a mesh are for some
/// seconds after they meet. Once they share one, the announcements settle who missed what.
#[inline(never)]
fn keeps_group_look(m: &Mesh, msg: &SceneMsg) -> bool {
    use splanc_mesh::look::SAME_S;
    let g = m.bs.group;
    if msg.flags & SceneMsg::GROUP == 0 || !g.known() {
        return false;
    }
    let now = look_now_s(m, m.blobs.now_us);
    if now != 0 && msg.apply_at > now.saturating_add(SAME_S) {
        return true;
    }
    let same = |h: &Hash| {
        m.blobs.held(h).is_some_and(|i| {
            let b = m.blobs.s[i].bytes();
            g.id == if client_arm(b).is_some_and(|(a, _)| a == arm::SUBMIT_EFFECT) { GroupLook::id_of(b) } else { scene_id(b) }
        })
    };
    msg.apply_at.saturating_add(SAME_S) < g.at_s && !msg.blobs().iter().any(|(h, _)| same(h))
}

/// A catch-up with neither the group's flag nor a time (a 1.19.x gateway after a restart) must
/// not replace a look whose time this lamp knows. The effect showing already goes on: with it
/// come the group's settings. After [`keeps_local_look`], which brings the record up to date.
#[inline(never)]
fn keeps_known_look(m: &Mesh, msg: &SceneMsg) -> bool {
    let Some(l) = m.bs.look.filter(|l| l.at_s != 0 && shown_hash(m) == Some(l.hash)) else { return false };
    msg.apply_at == 0 && msg.flags & SceneMsg::GROUP == 0 && !msg.blobs().iter().any(|(h, _)| *h == l.hash)
}

/// The render task applied our staged frame: it is a plain held blob again.
#[inline(never)]
unsafe fn staged_poll(m: &mut Mesh, now_us: i64) {
    if m.blobs.s.iter().any(|s| s.state == SlotState::Staged) {
        let mut f: *const u8 = core::ptr::null();
        let r = lm_mesh_staged_take(&mut f);
        if r != 0 {
            if let Some(s) = m.blobs.s.iter_mut().find(|s| s.ptr as *const u8 == f) {
                s.state = SlotState::Held;
                s.used_us = now_us;
            }
            if r == 1 {
                m.bs.loaded += 1;
            } else if r == 3 {
                let (group, change_s) = m.bs.mesh_fx.take().map_or((false, None), |f| (f.group, f.change_s));
                if let Some(i) = m.blobs.s.iter().position(|s| s.ptr as *const u8 == f) {
                    passed_over(m, i, group, change_s, now_us);
                }
            } else {
                m.bs.refused += 1;
            }
            m.log(format_args!("[mesh] staged effect r={r}"));
        }
    }
}

/// A due scene: applied now, except a catch-up while this member's fx.pb isn't known (a P4
/// that just booted: its front end has no current copy yet). The ordering rule needs it, so
/// the catch-up waits for it, at most [`CATCHUP_WAIT_US`]; then it applies under the old rule.
/// Nothing shows differently while it waits: the fixture keeps rendering what it has (on a P4,
/// the effect it restored at boot).
#[inline(never)]
fn scene_work(m: &mut Mesh, now_us: i64) {
    let Some((_, msg)) = m.bs.work.scene else { return };
    let catch_up = msg.flags & SceneMsg::CATCH_UP != 0 && msg.flags & SceneMsg::VISITOR == 0;
    if catch_up {
        let since = match m.bs.catchup_wait {
            Some((op, t)) if op == msg.op_id => t,
            _ => {
                m.bs.catchup_wait = Some((msg.op_id, now_us));
                now_us
            }
        };
        let mut gen = 0u32;
        let known = unsafe { lm_mesh_fx_gen(&mut gen) } != 0;
        let waited_ms = (now_us - since) / 1000;
        if !known && now_us - since < CATCHUP_WAIT_US {
            // Keep its blobs from the idle sweep while it waits.
            for (h, _) in msg.blobs() {
                if let Some(i) = m.blobs.held(h) {
                    m.blobs.s[i].used_us = now_us;
                }
            }
            return;
        }
        if !known {
            m.bs.catchups_waited_out += 1;
        }
        if waited_ms > 0 {
            m.log(format_args!(
                "[mesh] catch-up op={:x} waited_ms={waited_ms} for this fixture's effect: {}",
                msg.op_id,
                if known { "known" } else { "still unknown, old rule" }
            ));
        }
    }
    m.bs.catchup_wait = None;
    if let Some((origin, msg)) = m.bs.work.scene.take() {
        apply_scene(m, origin, &msg, now_us);
    }
}

/// The gateway's `mesh_send{inner: submit_effect}`: check it, keep a copy, start the share.
/// The app's direct reply (what the load would answer, `result_ready` or the error) in `out`;
/// returns its length, or Err(a MeshResult error).
pub fn share(m: &mut Mesh, conn: usize, op: u32, s: &crate::mesh_gw::Send<'_>, now_us: i64, out: &mut [u8]) -> Result<usize, u32> {
    use crate::mesh_gw::err;
    extern "C" {
        fn lm_fx_check_effect(frame: *const u8, len: usize, store_ok: bool) -> u32;
    }
    m.blobs.now_us = now_us;
    // The app's direct reply: what the load would answer.
    let store = is_store(s.inner);
    let check = unsafe { lm_fx_check_effect(s.inner.as_ptr(), s.inner.len(), store) };
    let n = load_reply(s.inner, check, out).ok_or(err::BAD_REQUEST)?;
    if check != 0 {
        return Ok(n);
    }
    if s.inner.len() > blob::BLOB_MAX {
        return Err(err::TOO_BIG);
    }
    if m.bs.share.is_some() || m.stack.distributing() || m.bs.module.is_some() {
        return Err(err::BUSY);
    }
    let Some(i) = m.blobs.put(s.inner, true) else { return Err(err::BUSY) };
    let (hash, len) = (m.blobs.s[i].hash, m.blobs.s[i].len);
    let held = m.bs.held.map(|h| (h.hash, h.targets));
    // A store share is never cued or timed: every target stores it once it has it.
    match if store { Plan::Distribute(None) } else { plan(held, &hash, s.targets(), s.hold, s.apply_at) } {
        Plan::ApplyHeld(at) => {
            cue_apply(m, conn, op, i, s, at, now_us)?;
            return Ok(n);
        }
        Plan::Hold => {
            cue(m, conn, op, i, s, now_us)?;
            return Ok(n);
        }
        Plan::Distribute(_) => {
            // A new share replaces a cue of another blob.
            if !store && held.is_some_and(|(h, _)| h != hash) {
                drop_held(m);
            }
        }
    }
    // The switch goes on the show clock: start one now if there is none (desk #79), so the
    // members have it (signed TIME_BASE / beacons) by the second phase.
    ensure_epoch(m, conn, now_us);
    let mut fetch = if s.timeout_ms == 0 { splanc_mesh::stack::FETCH_TIMEOUT_US } else { i64::from(s.timeout_ms.min(60_000)) * 1000 };
    if let Some(at) = s.apply_at {
        // The caller's switch time: stop fetching in time to tell everyone.
        fetch = fetch_until(fetch, at, crate::mesh_gw::local_epoch_ms(m).map(|ep| now_us / 1000 - ep));
    }
    if let Err(e) = m.stack.distribute(now_us, conn, op, s.targets(), (hash, len as u16), fetch) {
        m.blobs.s[i].pinned = false;
        return Err(crate::mesh_gw::send_err(e));
    }
    m.bs.held = None;
    let lead_ms = if s.lead_ms > 0 { s.lead_ms } else { DEFAULT_LEAD_MS };
    m.bs.share = Some(Share { op, hash, len, lead_ms, at: s.apply_at, timeout_us: 3_000_000, started_us: now_us, group: !store && matches!(s.targets(), Targets::All), local: !s.skip_gateway && !store });
    let heap = unsafe { esp_get_free_heap_size() };
    m.log(format_args!("[mesh] gw share op={op:x} len={len} store={} heap={heap}", store as u8));
    Ok(n)
}

/// The gateway's `mesh_send{inner: submit_module | submit_driver, targets{nodes}}`: one
/// fixture's LED-groups module (docs/design/led-groups.md §5.2; or several fixtures'
/// identical one), or a sensor driver (docs/design/mesh-messaging.md §5), to the targeted
/// members only, as a blob they fetch from here and dispatch on arrival (no show-clock
/// switch, never loaded on the gateway: the host sends its own directly). The app's direct
/// reply is result_ready{map_id: "fxm:<import hash>" | "drv:<program hash>"} (or a module's
/// error bad_module / module_too_large); each member's answer comes in the MeshResult (a
/// module's code 0xb020 stale / 0xb021 bad / 0xb022 too large; a driver's load error). One at
/// a time, and not during an effect share: a member holds one pending scene, so the host
/// waits for each result (BUSY).
pub fn share_module(m: &mut Mesh, conn: usize, op: u32, s: &crate::mesh_gw::Send<'_>, now_us: i64, out: &mut [u8]) -> Result<usize, u32> {
    use crate::mesh_gw::err;
    extern "C" {
        fn lm_gm_check(frame: *const u8, len: usize) -> u32;
    }
    m.blobs.now_us = now_us;
    let driver = client_arm(s.inner).is_some_and(|(a, _)| a == arm::SUBMIT_DRIVER);
    let (check, n) = if driver {
        (0, driver_reply(s.inner, out).ok_or(err::BAD_REQUEST)?)
    } else {
        let check = unsafe { lm_gm_check(s.inner.as_ptr(), s.inner.len()) };
        (check, module_reply(s.inner, check, out).ok_or(err::BAD_REQUEST)?)
    };
    if check != 0 {
        return Ok(n);
    }
    // A module or a driver is one fixture's: name the members (never every member or a group).
    if s.n_nodes == 0 {
        return Err(err::BAD_REQUEST);
    }
    if s.inner.len() > blob::BLOB_MAX {
        return Err(err::TOO_BIG);
    }
    if m.bs.share.is_some() || m.stack.distributing() || m.bs.module.is_some() {
        return Err(err::BUSY);
    }
    let Some(i) = m.blobs.put(s.inner, true) else { return Err(err::BUSY) };
    let (hash, len) = (m.blobs.s[i].hash, m.blobs.s[i].len);
    let flags = SceneMsg::APPLY | SceneMsg::NOW | if s.want_reply { SceneMsg::WANT_REPLY } else { 0 };
    let timeout = if s.timeout_ms == 0 { MODULE_TIMEOUT_US } else { i64::from(s.timeout_ms.min(60_000)) * 1000 };
    let Some(msg) = SceneMsg::new(op, flags, 0, s.targets(), &[(hash, len as u16)]) else {
        m.blobs.s[i].pinned = false;
        return Err(err::BAD_REQUEST);
    };
    let answer_arm = if driver { arm::SUBMIT_DRIVER } else { arm::SUBMIT_MODULE };
    if let Err(e) = m.stack.share_as(now_us, conn, &msg, timeout, answer_arm as u8) {
        m.blobs.s[i].pinned = false;
        return Err(crate::mesh_gw::send_err(e));
    }
    m.bs.module = Some(ModShare { op, hash, want_reply: s.want_reply, until_us: now_us + timeout + 1_000_000 });
    m.bs.modules_sent += 1;
    m.log(format_args!("[mesh] gw {} op={op:x} len={len} to={}", if driver { "driver" } else { "module" }, s.n_nodes));
    Ok(n)
}

/// The reply a driver share gives the app: result_ready{map_id: "drv:<FNV-1a of the fxb>"},
/// the hash the member records report for the loaded driver (driver_ffi.rs `fnv1a`).
fn driver_reply(frame: &[u8], out: &mut [u8]) -> Option<usize> {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let h = module_fxm(frame).iter().fold(0x811c_9dc5u32, |h, &x| (h ^ u32::from(x)).wrapping_mul(0x0100_0193));
    let mut id = *b"drv:00000000";
    for k in 0..8 {
        id[4 + k] = HEX[((h >> (28 - 4 * k)) & 0xf) as usize];
    }
    let n = id.len();
    let o = out.get_mut(..4 + n)?;
    o[..4].copy_from_slice(&[(8 << 3) | 2, (2 + n) as u8, 0x0a, n as u8]);
    o[4..].copy_from_slice(&id);
    Some(4 + n)
}

/// A module share is over (every target answered, or its time ran out): let its blob go.
fn module_done(m: &mut Mesh, ms: ModShare) {
    m.bs.module = None;
    if let Some(i) = m.blobs.held(&ms.hash) {
        m.blobs.s[i].pinned = false;
    }
}

/// The `fxm` of a submit_module frame, or the `fxb` of a submit_driver (field 1 of its body).
fn module_fxm(frame: &[u8]) -> &[u8] {
    let Some((_, body)) = client_arm(frame) else { return &[] };
    let b = &frame[body];
    if b.first() != Some(&0x0a) {
        return &[];
    }
    let mut o = 1usize;
    let mut len = 0usize;
    for sh in (0..35).step_by(7) {
        let Some(&x) = b.get(o) else { return &[] };
        o += 1;
        len |= usize::from(x & 0x7f) << sh;
        if x & 0x80 == 0 {
            return b.get(o..o + len).unwrap_or(&[]);
        }
    }
    &[]
}

/// The reply a submit_module of `frame` would give: result_ready{map_id: "fxm:<import hash>"}
/// (check 0), or error{code: bad_module | module_too_large}.
fn module_reply(frame: &[u8], check: u32, out: &mut [u8]) -> Option<usize> {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut id = *b"fxm:00000000";
    let (arm, s): (u8, &[u8]) = match check {
        0 => {
            let f = module_fxm(frame);
            let h = f.get(8..12).map_or(0, |b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]));
            for k in 0..8 {
                id[4 + k] = HEX[((h >> (28 - 4 * k)) & 0xf) as usize];
            }
            (8, &id[..])
        }
        0xb022 => (9, b"module_too_large"),
        _ => (9, b"bad_module"),
    };
    let n = s.len();
    let o = out.get_mut(..4 + n)?;
    o[..4].copy_from_slice(&[(arm << 3) | 2, (2 + n) as u8, 0x0a, n as u8]);
    o[4..].copy_from_slice(s);
    Some(4 + n)
}

/// A kiosk visitor's own effect for the group (D-720, mesh_gw.rs visitor_send): one scene
/// on the `VISITOR` port that every target fetches and loads at once (unsynchronised: a
/// visitor's play, not a show cue). Kept unpinned here (the gateway loads its own copy from
/// the app's frame); never stored. An effect this player would refuse is not shared (the
/// local load answers the error).
pub fn visitor_share(m: &mut Mesh, conn: usize, op: u32, inner: &[u8], targets: Targets, now_us: i64) -> Result<(), SendError> {
    extern "C" {
        fn lm_fx_check_effect(frame: *const u8, len: usize, store_ok: bool) -> u32;
    }
    m.blobs.now_us = now_us;
    if unsafe { lm_fx_check_effect(inner.as_ptr(), inner.len(), false) } != 0 || inner.len() > blob::BLOB_MAX {
        return Ok(());
    }
    if m.bs.share.is_some() || m.stack.distributing() {
        return Err(SendError::QueueFull);
    }
    let Some(i) = m.blobs.put(inner, false) else { return Err(SendError::QueueFull) };
    let (hash, len) = (m.blobs.s[i].hash, m.blobs.s[i].len);
    let msg = SceneMsg::new(op, SceneMsg::APPLY | SceneMsg::NOW, 0, targets, &[(hash, len as u16)]).ok_or(SendError::TooBig)?;
    m.stack.send_visitor_scene(now_us, conn, &msg, 3_000_000)?;
    m.log(format_args!("[mesh] visitor share op={op:x} len={len}"));
    Ok(())
}

/// The show clock for a cue's switch: start one now if there is none (desk #79), so the
/// members have it by the switch.
fn ensure_epoch(m: &mut Mesh, conn: usize, now_us: i64) {
    if crate::mesh_gw::local_epoch_ms(m).is_none() && m.stack.time.synced() {
        let e = m.stack.time.mesh_us(now_us);
        if let Some(se) = m.stack.originate_epoch(splanc_mesh::stack::EpochSource::Connection(conn), Some(e)) {
            m.tb_originated += 1;
            crate::log_epoch(m, "originated", se);
        }
    }
}

/// A cue ("mesh_cue", `hold`): every target fetches blob `i` and answers "have" (the
/// pushed result of `op`); nothing loads anywhere. The blob stays pinned here for the
/// share that switches to it. Alone in the session: refused (NO_MEMBERS), loading nothing,
/// so the caller uses this fixture directly.
#[inline(never)]
fn cue(m: &mut Mesh, conn: usize, op: u32, i: usize, s: &crate::mesh_gw::Send<'_>, now_us: i64) -> Result<(), u32> {
    let (hash, len) = (m.blobs.s[i].hash, m.blobs.s[i].len);
    if m.bs.held.is_some_and(|h| h.hash != hash) {
        drop_held(m);
    }
    ensure_epoch(m, conn, now_us);
    let fetch = if s.timeout_ms == 0 { splanc_mesh::stack::FETCH_TIMEOUT_US } else { i64::from(s.timeout_ms.min(60_000)) * 1000 };
    let msg = SceneMsg::new(op, SceneMsg::WANT_REPLY, 0, s.targets(), &[(hash, len as u16)]).ok_or(crate::mesh_gw::err::TOO_BIG)?;
    if let Err(e) = m.stack.share(now_us, conn, &msg, fetch) {
        m.bs.held = None;
        m.blobs.s[i].pinned = false;
        return Err(crate::mesh_gw::send_err(e));
    }
    m.bs.held = Some(Held { hash, targets: s.targets(), since_us: now_us });
    let heap = unsafe { esp_get_free_heap_size() };
    m.log(format_args!("[mesh] gw cue op={op:x} len={len} heap={heap}"));
    Ok(())
}

/// The cue's switch ("mesh_cue", `apply_at` and the cued frame): every target loads the
/// blob it holds at `at` on the show clock, this fixture too (unless `skip_gateway`); no
/// fetch first. A member that dropped it meanwhile fetches it and answers [`LATE`].
#[inline(never)]
fn cue_apply(m: &mut Mesh, conn: usize, op: u32, i: usize, s: &crate::mesh_gw::Send<'_>, at: u32, now_us: i64) -> Result<(), u32> {
    let Some(h) = m.bs.held.take() else { return Err(crate::mesh_gw::err::BAD_REQUEST) };
    let len = m.blobs.s[i].len;
    let flags = SceneMsg::APPLY | SceneMsg::WANT_REPLY;
    let msg = SceneMsg::new(op, flags, at, h.targets, &[(h.hash, len as u16)]).ok_or(crate::mesh_gw::err::TOO_BIG)?;
    match m.stack.share(now_us, conn, &msg, 3_000_000) {
        // Every member left meanwhile: this fixture still switches, as the caller asked.
        Ok(_) | Err(splanc_mesh::stack::SendError::NoRecipients) => {}
        Err(e) => {
            m.blobs.s[i].pinned = false;
            return Err(crate::mesh_gw::send_err(e));
        }
    }
    let group = matches!(h.targets, Targets::All);
    if group {
        m.stack.scene_changed(now_us);
        m.bs.share_ops = [m.bs.share_ops[1], op];
    }
    m.blobs.s[i].pinned = false;
    let local = if s.skip_gateway {
        if group {
            group_changed(m, i);
        }
        "none"
    } else {
        stage_local(m, i, Some(at), group, now_us, now_us) // (the switch is asked for now)
    };
    let ms = (now_us - h.since_us) / 1000;
    m.log(format_args!("[mesh] gw cue apply op={op:x} at={at} cued_ms={ms} local={local}"));
    Ok(())
}

/// `submit_effect`'s top-level field `f`: a LEN field's bytes, or a varint's value.
fn submit_field(frame: &[u8], f: u64) -> Option<(u64, &[u8])> {
    let (_, body) = client_arm(frame)?;
    let b = &frame[body];
    let mut o = 0usize;
    let var = |b: &[u8], o: &mut usize| -> Option<u64> {
        let mut v = 0u64;
        for sh in (0..64).step_by(7) {
            let x = *b.get(*o)?;
            *o += 1;
            v |= u64::from(x & 0x7f) << sh;
            if x & 0x80 == 0 {
                return Some(v);
            }
        }
        None
    };
    while o < b.len() {
        let key = var(b, &mut o)?;
        let len = match key & 7 {
            0 => {
                let v = var(b, &mut o)?;
                if key >> 3 == f {
                    return Some((v, &[]));
                }
                continue;
            }
            2 => var(b, &mut o)? as usize,
            1 => 8,
            5 => 4,
            _ => return None,
        };
        if key >> 3 == f {
            return Some((0, b.get(o..o + len)?));
        }
        o += len;
    }
    None
}

/// `submit_effect`'s `effect_id` (field 1), if any.
fn effect_id(frame: &[u8]) -> &[u8] {
    submit_field(frame, 1).map_or(&[], |f| f.1)
}

/// A `submit_effect` with `store` (field 5): an effect share that goes into every target's
/// effect store ("mesh_store") instead of onto a deck.
pub fn is_store(frame: &[u8]) -> bool {
    client_arm(frame).is_some_and(|(a, _)| a == arm::SUBMIT_EFFECT) && submit_field(frame, 5).is_some_and(|f| f.0 != 0)
}

/// The reply a load of `frame` would give: result_ready{map_id: effect_id} (check 0), or
/// error{code: bad_fxb | effect_too_large}. By hand (one short LEN field: ids < 100 B).
fn load_reply(frame: &[u8], check: u32, out: &mut [u8]) -> Option<usize> {
    let (arm, s): (u8, &[u8]) = match check {
        0 => (8, effect_id(frame)),
        2 => (9, b"effect_too_large"),
        _ => (9, b"bad_fxb"),
    };
    let n = s.len().min(100);
    let o = out.get_mut(..4 + n)?;
    // ServerMessage.<arm> = { field 1: string }.
    o[..4].copy_from_slice(&[(arm << 3) | 2, (2 + n) as u8, 0x0a, n as u8]);
    o[4..].copy_from_slice(&s[..n]);
    Some(4 + n)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_store_share_is_told_apart() {
        // submit_effect{effect_id: "x", store: true} / {effect_id: "x"} / set_effect{}.
        let store = [0xaa, 0x01, 5, 0x0a, 1, b'x', 0x28, 0x01];
        let load = [0xaa, 0x01, 3, 0x0a, 1, b'x'];
        assert!(is_store(&store));
        assert!(!is_store(&load));
        assert!(!is_store(&[0xb2, 0x01, 0]));
        assert_eq!(effect_id(&store), b"x");
        assert_eq!(effect_id(&load), b"x");
        // store: false, and a truncated body.
        assert!(!is_store(&[0xaa, 0x01, 2, 0x28, 0x00]));
        assert!(!is_store(&[0xaa, 0x01, 2, 0x28, 0x81]));
    }

    #[test]
    fn a_cue_then_its_switch_skips_the_fetch() {
        let (h, other) = ([1u8; 32], [2u8; 32]);
        let all = Targets::All;
        let two = Targets::nodes(&[3, 4]).unwrap();
        // Older apps (no cue fields): fetch, then lead_ms after.
        assert_eq!(plan(None, &h, all, false, None), Plan::Distribute(None));
        // A cue: hold, whatever else it says.
        assert_eq!(plan(None, &h, all, true, Some(9)), Plan::Hold);
        assert_eq!(plan(Some((other, all)), &h, all, true, None), Plan::Hold);
        // Its switch: the same blob to the same targets with a time.
        assert_eq!(plan(Some((h, all)), &h, all, false, Some(1234)), Plan::ApplyHeld(1234));
        // Another blob, other targets, or no cue: fetch first, switch at the caller's time.
        assert_eq!(plan(Some((other, all)), &h, all, false, Some(1234)), Plan::Distribute(Some(1234)));
        assert_eq!(plan(Some((h, two)), &h, all, false, Some(1234)), Plan::Distribute(Some(1234)));
        assert_eq!(plan(None, &h, two, false, Some(7)), Plan::Distribute(Some(7)));
        // The cue's blob without a time: a plain share.
        assert_eq!(plan(Some((h, all)), &h, all, false, None), Plan::Distribute(None));
    }

    #[test]
    fn a_module_reply_names_its_import_hash() {
        // ClientMessage{ submit_module(144) { fxm(1) = "FXM1" v1 0 n 0 | import_hash ... } }.
        let mut fxm = b"FXM1\x01\x00\x01\x00".to_vec();
        fxm.extend_from_slice(&0x1a2b_3c4du32.to_le_bytes());
        fxm.extend_from_slice(&[0; 12]);
        let mut body = vec![0x0a, fxm.len() as u8];
        body.extend_from_slice(&fxm);
        let mut frame = vec![0x82, 0x09, body.len() as u8];
        frame.extend_from_slice(&body);
        assert_eq!(module_fxm(&frame), &fxm[..]);
        let mut out = [0u8; 64];
        let n = module_reply(&frame, 0, &mut out).unwrap();
        assert_eq!(&out[..n], b"\x42\x0e\x0a\x0cfxm:1a2b3c4d");
        let n = module_reply(&frame, 0xb022, &mut out).unwrap();
        assert_eq!(&out[4..n], b"module_too_large");
        let n = module_reply(&frame, 0xb021, &mut out).unwrap();
        assert_eq!(&out[4..n], b"bad_module");
        assert_eq!(module_fxm(&[0x82, 0x09, 0]), &[] as &[u8]);
    }

    /// A driver share answers result_ready{map_id: "drv:<FNV-1a of its fxb>"}, the hash a
    /// member's records report for the driver it loaded (driver_ffi.rs fnv1a).
    #[test]
    fn a_driver_reply_names_its_program_hash() {
        // ClientMessage{ submit_driver(51) { fxb(1) = "abc", poll_interval_ms(2) = 50 } }.
        let frame = [0x9a, 0x03, 7, 0x0a, 3, b'a', b'b', b'c', 0x10, 50];
        assert_eq!(module_fxm(&frame), b"abc");
        let mut out = [0u8; 32];
        let n = driver_reply(&frame, &mut out).unwrap();
        // FNV-1a("abc") = 0x1a47e90b.
        assert_eq!(&out[..n], b"\x42\x0e\x0a\x0cdrv:1a47e90b");
    }

    /// A reboot: the record goes to flash and comes back (lm_mesh_look_store / _load).
    fn reboot(r: LocalLook) -> Option<LocalLook> {
        LocalLook::decode(&r.encode())
    }

    #[test]
    fn a_catch_up_leaves_a_newer_local_load_showing() {
        let (mesh_look, mine) = ([7u8; 32], [9u8; 32]);
        // The mesh shared its look (mesh second 100); this member applied it, then the app
        // loaded another effect here directly at 160.
        let applied = LocalLook::observe(None, mesh_look, Some(mesh_look), 101, 0);
        assert!(!applied.local);
        let local = LocalLook::observe(Some(applied), mine, Some(mesh_look), 161, 0);
        assert_eq!(local, LocalLook { hash: mine, local: true, at_s: 161 });
        // A catch-up of the look changed at 100 (an app session to the gateway later, or this
        // member rebooting): the local load is newer, it stays.
        assert!(LocalLook::keeps(Some(local), Some(mine), 101));
        // The same within the second of the change (the local load came after it here).
        assert!(LocalLook::keeps(Some(local), Some(mine), 161));
        // Across a reboot: the record comes back from flash, fx.pb is the same frame, so
        // re-reading it keeps the record (and its time), and the rule holds.
        let back = reboot(local).expect("decodes");
        assert_eq!(back, local);
        let seen = LocalLook::observe(Some(back), mine, None, 900, 0);
        assert_eq!(seen, local, "a reboot is not a new load");
        assert!(LocalLook::keeps(Some(seen), Some(mine), 101));
    }

    #[test]
    fn a_catch_up_applies_a_newer_mesh_change() {
        let (mine, newer) = ([9u8; 32], [3u8; 32]);
        let local = LocalLook { hash: mine, local: true, at_s: 161 };
        // The gateway's look changed at 300 while this member was away: it takes it.
        assert!(!LocalLook::keeps(Some(local), Some(mine), 301));
        // Across a reboot too.
        assert!(!LocalLook::keeps(reboot(local), Some(mine), 301));
        // Once applied, fx.pb is the mesh's: the record says so, and the next catch-up
        // (even of an older change) applies, as before.
        let applied = LocalLook::observe(Some(local), newer, Some(newer), 302, 0);
        assert!(!applied.local);
        assert!(!LocalLook::keeps(Some(applied), Some(newer), 101));
        assert!(!LocalLook::keeps(reboot(applied), Some(newer), 101));
    }

    #[test]
    fn unknown_times_or_effects_keep_the_old_rule() {
        let mine = [9u8; 32];
        let local = LocalLook { hash: mine, local: true, at_s: 161 };
        // An older gateway (no change time in its catch-up), a load before mesh time synced,
        // no record, an fx.pb not known now, or one the record doesn't describe: applies.
        assert!(!LocalLook::keeps(Some(local), Some(mine), 0));
        assert!(!LocalLook::keeps(Some(LocalLook { at_s: 0, ..local }), Some(mine), 101));
        assert!(!LocalLook::keeps(None, Some(mine), 101));
        assert!(!LocalLook::keeps(Some(local), None, 101));
        assert!(!LocalLook::keeps(Some(local), Some([1u8; 32]), 101));
        // A torn or foreign file is no record.
        let b = local.encode();
        assert_eq!(LocalLook::decode(&b[..b.len() - 1]), None);
        let mut v = b;
        v[2] = 2;
        assert_eq!(LocalLook::decode(&v), None);
    }

    // --- A member's catch-up against its fx.pb as it really is (the FFI side: test_fx) --------

    extern crate std;
    use crate::test_fx;
    use std::vec::Vec;

    /// A fresh mesh block on this test's thread (a boot: nothing read yet).
    struct Member {
        _block: Vec<u8>,
        m: *mut Mesh,
    }

    impl Member {
        fn boot() -> Member {
            let mut block = std::vec![0u8; crate::ns_mesh_size() as usize];
            let mac = [0x02, 0, 0, 0, 0, 0x42];
            let m = unsafe { crate::ns_mesh_create(block.as_mut_ptr(), crate::ns_mesh_size(), mac.as_ptr(), 1, 0, 0) };
            assert!(!m.is_null());
            Member { _block: block, m }
        }
        fn m(&mut self) -> &mut Mesh {
            unsafe { &mut *self.m }
        }
        fn tick(&mut self, now_us: i64) {
            unsafe { after_tick(self.m(), now_us) };
        }
        /// The gateway's catch-up of its look `fx` (changed at mesh second `change_s`): its
        /// blob is held here, the scene is due.
        fn catch_up(&mut self, fx: &[u8], change_s: u32, op: u32) {
            let m = self.m();
            let i = m.blobs.put(fx, false).expect("room");
            let mut blobs = [([0u8; 32], 0u16); splanc_mesh::blob::SCENE_BLOBS];
            blobs[0] = (m.blobs.s[i].hash, fx.len() as u16);
            let msg = SceneMsg {
                op_id: op,
                flags: SceneMsg::APPLY | SceneMsg::NOW | SceneMsg::CATCH_UP,
                apply_at: change_s,
                targets: Targets::All,
                n: 1,
                blobs,
            };
            m.bs.work.scene = Some((7, msg));
        }
        /// What the catch-up put on the dispatch queue (a load of the gateway's look) and
        /// whether it left the local look: (frames queued, catch-ups kept).
        fn outcome(&mut self) -> (u8, u32) {
            let m = self.m();
            (m.bs.dq_n, m.bs.catchups_kept)
        }
    }

    /// A kiosk visitor's effect for the group (D-720) loads at once, marked for this lamp's
    /// kiosk gate, whatever start time it names (main.cpp
    /// lm_mesh_staged_take).
    #[test]
    fn a_visitors_scene_loads_at_once() {
        use crate::test_kiosk::{DISPATCH_VISITOR, MEMBER_OK};
        reset_fx();
        let fx = fx_pb(b'v', 0x10);
        let mut b = Member::boot();
        assert!(MEMBER_OK.with(|c| c.get()), "a kiosk that takes the group's visitors");
        let staged = || test_fx::STAGE_SINCE.with(|c| c.take()).is_some();
        staged();
        let mut scene = |op: u32, flags: u8, now_us: i64| {
            let m = b.m();
            let i = m.blobs.held(&sha256(&fx)).unwrap_or_else(|| m.blobs.put(&fx, false).expect("room"));
            let mut blobs = [([0u8; 32], 0u16); splanc_mesh::blob::SCENE_BLOBS];
            blobs[0] = (m.blobs.s[i].hash, fx.len() as u16);
            m.bs.work.scene = Some((7, SceneMsg { op_id: op, flags, apply_at: 9_000, targets: Targets::All, n: 1, blobs }));
            b.tick(now_us);
            let (mut f, mut n) = (core::ptr::null(), 0u32);
            let mut marked = Vec::new();
            while unsafe { ns_mesh_take_dispatch(b.m, &mut f, &mut n) } != 0 {
                marked.push(DISPATCH_VISITOR.with(|c| c.get()));
                unsafe { ns_mesh_dispatch_done(b.m, 0, 0) };
            }
            (staged(), marked)
        };
        assert_eq!(scene(0x71, SceneMsg::APPLY | SceneMsg::VISITOR, 1_000_000), (false, std::vec![true]));
        assert_eq!(scene(0x72, SceneMsg::APPLY | SceneMsg::VISITOR | SceneMsg::CATCH_UP, 2_000_000), (false, std::vec![true]));
        assert_eq!(scene(0x73, SceneMsg::APPLY, 3_000_000).0, true, "the owner's keeps its start time");
    }

    impl Drop for Member {
        fn drop(&mut self) {
            self.m().blobs.free_all();
        }
    }

    /// A frame built with `body`: ClientMessage{ arm { .. } }.
    fn frame(arm: u32, body: impl FnOnce(&mut crate::mesh_gw::Pb<'_>)) -> Vec<u8> {
        let mut b = [0u8; 700];
        let n = {
            let mut w = crate::mesh_gw::Pb::new(&mut b);
            w.msg(arm, body);
            assert!(w.ok);
            w.n
        };
        b[..n].to_vec()
    }

    impl Member {
        /// The app's `f` on connection 1: (the return, the inner frame to dispatch here).
        fn app(&mut self, f: &[u8], now_us: i64) -> (i32, Vec<u8>) {
            let mut out = [0u8; 1024];
            let (mut ip, mut il) = (core::ptr::null(), 0u32);
            let n = unsafe { crate::mesh_gw::ns_mesh_app(self.m, 1, f.as_ptr(), f.len() as u32, now_us, out.as_mut_ptr(), out.len() as u32, &mut ip, &mut il) };
            let inner = if n == -3 { unsafe { core::slice::from_raw_parts(ip, il as usize) }.to_vec() } else { Vec::new() };
            (n, inner)
        }
        /// The app's mesh_send of `inner` to `nodes` (none: the whole mesh).
        fn send(&mut self, inner: &[u8], nodes: &[u32], now_us: i64) -> (i32, Vec<u8>) {
            let f = frame(99, |s| {
                if !nodes.is_empty() {
                    s.msg(2, |t| {
                        for &n in nodes {
                            t.u(1, n.into());
                        }
                    });
                }
                s.bytes(3, inner);
                s.u(4, 1);
            });
            self.app(&f, now_us)
        }
        /// A lamp in a mesh whose app holds the admin's grant: a gateway with a signing
        /// session (nobody else is in it).
        fn gateway() -> Member {
            use splanc_mesh::crypto::DeviceKey;
            use splanc_mesh::host_keys::AdminSigner;
            const MESH: u32 = 0x5350_4c40;
            let admin = AdminSigner::from_secret(b"catch-up-admin!!", MESH);
            let mut g = Member::boot();
            let pk = admin.public();
            let prov = frame(101, |a| {
                a.msg(crate::mesh_gw::op::PROVISION, |p| {
                    p.u(1, MESH.into());
                    p.bytes(2, &[0x51; 32]);
                    p.bytes(3, &pk);
                })
            });
            assert!(g.app(&prov, 0).0 > 0);
            let mut t = 0;
            while t < 6_000_000 {
                t += 5_000;
                unsafe { crate::ns_mesh_tick(g.m, t, 1, 1) };
            }
            let (me, dk) = (g.m().stack.me(), g.m().stack.dev.public_key());
            let mut gb = [0u8; 200];
            let n = splanc_mesh::admin::SessionMsg::Grant(admin.grant(MESH, 7, me, dk, 3_600)).encode(&mut gb).unwrap();
            let unlock = frame(101, |a| a.msg(crate::mesh_gw::op::UNLOCK, |p| p.bytes(1, &gb[..n])));
            assert!(g.app(&unlock, t).0 > 0);
            assert!(g.m().stack.signing_session(1), "unlocked");
            g
        }
    }

    /// The user gives ONE lamp another effect through the mesh: that lamp's own choice, as if
    /// loaded on it directly, not a change of the group. A catch-up of the group's older
    /// change must leave it showing.
    #[test]
    fn an_effect_sent_to_one_lamp_through_the_mesh_is_its_own() {
        reset_fx();
        let (e1, e2) = (fx_pb(b'1', 0x10), fx_pb(b'2', 0x80));
        let mut b = Member::boot();
        test_fx::write(&[], true); // no effect yet, and fx.pb's counter known
        b.tick(500_000); // the first look at fx.pb (none yet): the start is behind it
        test_fx::MESH_S.with(|c| c.set(Some(161)));
        let m = b.m();
        let me = m.stack.me();
        let i = m.blobs.put(&e2, false).expect("room");
        let hash = m.blobs.s[i].hash;
        let msg = SceneMsg::new(0x70, SceneMsg::APPLY | SceneMsg::NOW, 0, Targets::nodes(&[me]).unwrap(), &[(hash, e2.len() as u16)]).unwrap();
        m.bs.work.scene = Some((7, msg));
        b.tick(1_000_000);
        assert_eq!(b.outcome().0, 1, "it loads");
        b.m().bs.dq_n = 0;
        test_fx::write(&e2, true);
        b.tick(2_000_000);
        b.catch_up(&e1, 101, 0x71);
        b.tick(3_000_000);
        assert_eq!(b.outcome(), (0, 1), "the group's older look (101) replaced the lamp's own, newer one (161)");
    }

    /// Changing one lamp (or one lamp set) through the gateway is no change of the group: a
    /// lamp that joins later must not be sent a catch-up for it.
    #[test]
    fn a_change_for_one_lamp_is_no_change_of_the_group() {
        reset_fx();
        let mut g = Member::gateway();
        let set_effect = frame(splanc_mesh::gateway::arm::SET_EFFECT, |e| e.bytes(1, b"rain"));
        let before = g.m().stack.scene_gen;
        assert_eq!(g.send(&set_effect, &[0x1234], 7_000_000).0, -3);
        assert_eq!(g.m().stack.scene_gen, before, "one lamp's change counted as the group's");
        unsafe { crate::mesh_gw::ns_mesh_gw_local_done(g.m, 0) };
        assert_eq!(g.send(&set_effect, &[], 8_000_000).0, -3);
        assert_ne!(g.m().stack.scene_gen, before, "the whole mesh's change counts");
    }

    /// The gateway's own effect, chosen on it alone after the group's change, is not the
    /// group's look: a catch-up must not hand it to a lamp that joins.
    #[test]
    fn a_gateway_never_hands_out_its_own_effect_as_the_groups() {
        reset_fx();
        let (e1, e2) = (fx_pb(b'1', 0x10), fx_pb(b'2', 0x80));
        let mut g = Member::gateway();
        test_fx::MESH_S.with(|c| c.set(Some(101)));
        let (n, inner) = g.send(&e1, &[], 7_000_000);
        assert_eq!((n, &inner), (-3, &e1), "alone in the session: loaded here, for the whole mesh");
        test_fx::write(&e1, true);
        g.tick(8_000_000);
        let node = 0x1234;
        catch_up(g.m(), node, 8_100_000);
        assert_eq!(g.m().bs.catchups_sent, 1, "the group's effect is handed out");
        test_fx::MESH_S.with(|c| c.set(Some(161)));
        test_fx::write(&e2, true);
        g.tick(9_000_000);
        catch_up(g.m(), node, 9_100_000);
        assert_eq!(g.m().bs.catchups_sent, 1, "the gateway's own effect went out as the group's");
    }

    /// No memory for the effect's copy just when a member syncs: the catch-up is owed, not sent
    /// without the effect, and it is the newest look that goes out once there is room.
    #[test]
    fn a_catch_up_without_memory_for_the_effect_comes_again() {
        reset_fx();
        let (e1, e2) = (fx_pb(b'1', 0x10), fx_pb(b'2', 0x80));
        let mut g = Member::gateway();
        let said = |g: &mut Member| {
            let mut b = [0u8; crate::LOG];
            let n = unsafe { crate::ns_mesh_take_log(g.m, b.as_mut_ptr(), b.len() as u32) } as usize;
            let s = core::str::from_utf8(&b[..n]).unwrap();
            s.lines().filter_map(|l| l.split("catch-up node=1234 ").nth(1).map(std::string::String::from)).collect::<Vec<_>>()
        };
        let run = |g: &mut Member, from: i64, to: i64| (from..to).step_by(5_000).for_each(|t| {
            unsafe { crate::ns_mesh_tick(g.m, t, 1, 1) };
            g.tick(t);
        });
        test_fx::MESH_S.with(|c| c.set(Some(101)));
        g.send(&e1, &[], 7_000_000);
        test_fx::write(&e1, true);
        g.tick(8_000_000);
        g.m().blobs.free_all(); // (its own copy went after IDLE_US)
        g.m().blobs.fxpb_gen = None;
        said(&mut g);
        // Two tries fail, one log line; nothing has been sent.
        crate::tests::heap::fail_next(1);
        catch_up(g.m(), 0x1234, 8_100_000);
        assert_eq!((g.m().bs.catchups_sent, said(&mut g)), (0, std::vec!["waits: can't go out whole (tries=1)".into()]));
        run(&mut g, 8_105_000, 9_095_000);
        assert_eq!(g.m().bs.catchups_sent, 0, "not before its time");
        crate::tests::heap::fail_next(1);
        run(&mut g, 9_095_000, 9_200_000);
        assert_eq!((g.m().bs.catchups_sent, said(&mut g).len()), (0, 0));
        // The group's effect changes before there is room: that one is sent, once.
        test_fx::MESH_S.with(|c| c.set(Some(103)));
        g.send(&e2, &[], 9_200_000);
        test_fx::write(&e2, true);
        run(&mut g, 9_205_000, 14_000_000);
        assert_eq!((g.m().bs.catchups_sent, said(&mut g)), (1, std::vec!["blobs=1".into()]));
        let i = g.m().blobs.load_fxpb().expect("held");
        assert_eq!(g.m().blobs.s[i].bytes(), &e2[..]);
        assert_eq!(g.m().bs.group.id, GroupLook::id_of(&e2), "sent with the group's newest change");
    }

    /// The effect can't be copied for a long time: every member owed a catch-up gets its turn
    /// (more of them than the list holds), the tries become rare, and all get it in the end.
    #[test]
    fn a_catch_up_that_fails_for_long_holds_up_no_other_member() {
        reset_fx();
        let e1 = fx_pb(b'1', 0x10);
        let mut g = Member::gateway();
        test_fx::MESH_S.with(|c| c.set(Some(101)));
        g.send(&e1, &[], 7_000_000);
        test_fx::write(&e1, true);
        g.tick(8_000_000);
        g.m().blobs.free_all();
        g.m().blobs.fxpb_gen = None;
        let run = |g: &mut Member, from: i64, to: i64| {
            let mut log = std::string::String::new();
            for t in (from..to).step_by(5_000) {
                unsafe { crate::ns_mesh_tick(g.m, t, 1, 1) };
                g.tick(t);
                let mut b = [0u8; crate::LOG];
                let n = unsafe { crate::ns_mesh_take_log(g.m, b.as_mut_ptr(), b.len() as u32) } as usize;
                log.push_str(core::str::from_utf8(&b[..n]).unwrap());
            }
            log.lines().filter_map(|l| l.split("gw catch-up node=").nth(1).map(std::string::String::from)).collect::<Vec<_>>()
        };
        run(&mut g, 8_000_000, 8_005_000);
        // 0x1234 is a member of this mesh; the others are listed (their sends are refused as
        // "no member", which ends their turn like a sent one).
        for k in 0..6u16 {
            assert!(g.m().stack.fanout.touch(8_005_000, 0x2000 + k).is_some());
            g.m().stack.queue_catch_up(0x2000 + k);
        }
        assert!(g.m().stack.fanout.touch(8_005_000, 0x1234).is_some());
        g.m().stack.queue_catch_up(0x1234);
        crate::tests::heap::fail_next(1_000);
        let log = run(&mut g, 8_005_000, 100_000_000);
        assert_eq!(log.len(), 2, "one line at the start, one when the tries become rare: {log:?}");
        assert!(log[0].ends_with("whole (tries=1)") && log[1].ends_with("whole (tries=30)"), "{log:?}");
        // 30 tries at 1 s, then every 30 s: 37 s, 67 s, 97 s.
        assert_eq!((g.m().stack.catchup_fails, g.m().bs.catchups_sent), (32, 0));
        crate::tests::heap::fail_next(0);
        let log = run(&mut g, 100_000_000, 128_000_000);
        assert_eq!(log.len(), 7, "{log:?}");
        assert!(log.iter().any(|l| l.starts_with("1234 blobs=1")), "{log:?}");
        for k in 0..6 {
            assert!(log.iter().any(|l| l.starts_with(&std::format!("{:04x} ", 0x2000 + k))), "{k}: {log:?}");
        }
        assert_eq!(g.m().stack.catchup_fails, 0);
        // In turn: after three failed tries, for three members, the fourth one is next.
        g.m().blobs.free_all();
        g.m().blobs.fxpb_gen = None;
        for k in 0..6u16 {
            g.m().stack.queue_catch_up(0x2000 + k);
        }
        crate::tests::heap::fail_next(3);
        let log = run(&mut g, 128_000_000, 160_000_000);
        assert!(log[0].starts_with("2000 waits") && log[1].starts_with("2003 "), "{log:?}");
        assert_eq!(log.len(), 7, "{log:?}");
    }

    impl Member {
        /// A share of `fx` for `targets` from the mesh, applied here, and its fx.pb written.
        fn shared(&mut self, fx: &[u8], targets: Targets, extra: u8, at: u32, now_us: i64) {
            let m = self.m();
            let i = m.blobs.put(fx, false).expect("room");
            let hash = m.blobs.s[i].hash;
            m.bs.work.scene = Some((7, SceneMsg::new(0x90, SceneMsg::APPLY | SceneMsg::NOW | extra, at, targets, &[(hash, fx.len() as u16)]).unwrap()));
            self.tick(now_us);
            self.m().bs.dq_n = 0;
            test_fx::write(fx, true);
            self.tick(now_us + 10_000);
        }
    }

    /// The app computes the second half itself (FNV-1a of the effect id, top bit clear): the
    /// layout is part of what it reads.
    #[test]
    fn an_effects_id_has_its_effect_id_in_the_second_half() {
        let (a, b) = (fx_pb(b'1', 0x10), fx_pb(b'1', 0x80));
        let fnv = effect_id(&a).iter().fold(0x811c_9dc5u32, |h, &x| (h ^ u32::from(x)).wrapping_mul(16_777_619));
        let (ia, ib) = (GroupLook::id_of(&a), GroupLook::id_of(&b));
        assert_eq!(ia[4..], (fnv & 0x7fff_ffff).to_le_bytes());
        assert_eq!(ia[4..], ib[4..], "the same effect, edited");
        assert_ne!(ia[..4], ib[..4]);
        assert_ne!(ia[4..], GroupLook::id_of(&fx_pb(b'2', 0x10))[4..], "another effect");
        assert_eq!(GroupLook::id_of(b"nothing"), [0; 8]);
    }

    /// A fixture's own effect leaves what it knows of the group alone, across a restart, and
    /// a later change of the group is taken.
    #[test]
    fn a_lamp_keeps_the_groups_change_apart_from_its_own_effect() {
        reset_fx();
        let (e1, e2, e3) = (fx_pb(b'1', 0x10), fx_pb(b'2', 0x80), fx_pb(b'3', 0x40));
        let mut b = Member::boot();
        test_fx::MESH_S.with(|c| c.set(Some(101)));
        b.shared(&e1, Targets::All, 0, 0, 1_000_000);
        let g = GroupLook { id: GroupLook::id_of(&e1), at_s: 101 };
        assert_eq!(b.m().bs.group, g);
        // Its own, directly.
        test_fx::MESH_S.with(|c| c.set(Some(161)));
        test_fx::write(&e2, true);
        b.tick(2_000_000);
        assert_eq!((b.m().bs.group, b.m().bs.look.map(|r| (r.local, r.at_s))), (g, Some((true, 161))));
        drop(b);
        let mut b = Member::boot();
        b.tick(1_000_000);
        assert_eq!((b.m().bs.group, b.m().bs.look.map(|r| (r.local, r.at_s))), (g, Some((true, 161))), "after a restart");
        // The group's next change is taken.
        b.catch_up(&e3, 201, 0x91);
        b.tick(2_000_000);
        assert_eq!(b.outcome(), (1, 0));
    }

    /// The group's effect, picked again on one lamp after another one of its own, is that
    /// lamp's own (it was taken for the mesh's: the mark of the share stayed).
    #[test]
    fn the_groups_effect_loaded_directly_later_is_the_lamps_own() {
        reset_fx();
        let (e1, e2) = (fx_pb(b'1', 0x10), fx_pb(b'2', 0x80));
        let mut b = Member::boot();
        test_fx::MESH_S.with(|c| c.set(Some(101)));
        b.shared(&e1, Targets::All, 0, 0, 1_000_000);
        for (s, fx) in [(151, &e2), (161, &e1)] {
            test_fx::MESH_S.with(|c| c.set(Some(s)));
            test_fx::write(fx, true);
            b.tick(i64::from(s) * 1_000_000);
        }
        assert_eq!(b.m().bs.look.map(|r| (r.local, r.at_s)), Some((true, 161)));
        assert_eq!(b.m().bs.group.at_s, 101);
    }

    /// A direct load lands between a share's arrival and its switch: the share is still the
    /// group's when it switches.
    #[test]
    fn a_direct_load_before_the_switch_does_not_use_up_the_shares_mark() {
        reset_fx();
        let (e1, e2) = (fx_pb(b'1', 0x10), fx_pb(b'2', 0x80));
        let mut b = Member::boot();
        test_fx::MESH_S.with(|c| c.set(Some(101)));
        b.m().bs.mesh_fx = Some(MeshFx { hash: sha256(&e1), change_s: None, group: true });
        test_fx::write(&e2, true);
        b.tick(1_000_000);
        test_fx::write(&e1, true);
        b.tick(2_000_000);
        assert_eq!(b.m().bs.look.map(|r| r.local), Some(false));
        assert_eq!(b.m().bs.group.id, GroupLook::id_of(&e1));
    }

    /// An effect only found at the start (its record named another, or there was none), with mesh
    /// time still unknown, keeps no time through the first sync, on flash too (HITL a9db0d886d:
    /// "look 0 -> 6" at the sync). A real pick before the sync is still dated
    /// (a_pick_before_the_first_sync_is_dated_at_the_sync).
    #[test]
    fn an_effect_found_at_the_start_keeps_no_time_through_the_sync() {
        for named_other in [true, false] {
            reset_fx();
            let (e1, e2) = (fx_pb(b'1', 0x10), fx_pb(b'2', 0x80));
            if named_other {
                let r = encode_record(&LocalLook { hash: sha256(&e2), local: true, at_s: 40 }, &GroupLook::default());
                test_fx::LOOK.with(|l| *l.borrow_mut() = r.to_vec());
            }
            test_fx::write(&e1, true);
            let mut b = Member::boot();
            b.tick(500_000);
            assert_eq!(b.m().bs.look.map(|r| (r.hash, r.at_s)), Some((sha256(&e1), 0)), "named_other {named_other}");
            test_fx::MESH_S.with(|c| c.set(Some(12)));
            b.tick(5_500_000);
            assert_eq!(b.m().bs.look.map(|r| r.at_s), Some(0), "named_other {named_other}: dated at the sync");
            let stored = test_fx::LOOK.with(|l| l.borrow().clone());
            assert_eq!(decode_record(&stored).0.map(|r| r.at_s), Some(0), "named_other {named_other}: on flash");
        }
    }

    /// A shared effect lands while its blob is gone and the copy for the group's id fails once
    /// (no heap): the retry still knows it came from the mesh. Never recorded as the lamp's own.
    #[test]
    fn a_failed_copy_does_not_make_a_shared_effect_the_lamps_own() {
        for by_ctl in [false, true] {
            reset_fx();
            let (e1, e2) = (fx_pb(b'1', 0x10), fx_pb(b'2', 0x80));
            let mut b = Member::boot();
            test_fx::MESH_S.with(|c| c.set(Some(101)));
            test_fx::write(&e2, true);
            b.tick(500_000);
            if by_ctl {
                note_group_control(b.m(), arm::SET_EFFECT, 900_000);
            } else {
                b.m().bs.mesh_fx = Some(MeshFx { hash: sha256(&e1), change_s: None, group: true });
            }
            test_fx::COPY_FAILS.with(|c| c.set(1));
            test_fx::write(&e1, true);
            b.tick(1_000_000);
            assert_eq!(b.m().bs.look.map(|r| r.hash), Some(sha256(&e2)), "by_ctl {by_ctl}: nothing recorded yet");
            b.tick(1_000_000 + LOOK_POLL_US);
            assert_eq!(b.m().bs.look.map(|r| (r.hash, r.local)), Some((sha256(&e1), false)), "by_ctl {by_ctl}");
            assert_eq!(b.m().bs.group.id, GroupLook::id_of(&e1), "by_ctl {by_ctl}");
        }
    }

    /// Mixed versions. A 1.19.x gateway's catch-up doesn't say whose look it is: applied, as
    /// ever, but nothing is learned about the group. A new one's says it, with its time.
    #[test]
    fn an_older_gateways_catch_up_teaches_nothing_about_the_group() {
        for (extra, want) in [(0, GroupLook::default()), (SceneMsg::GROUP, GroupLook { id: GroupLook::id_of(&fx_pb(b'1', 0x10)), at_s: 101 })] {
            reset_fx();
            let e1 = fx_pb(b'1', 0x10);
            test_fx::MESH_S.with(|c| c.set(Some(300)));
            let mut b = Member::boot();
            test_fx::write(&fx_pb(b'2', 0x80), true);
            b.tick(500_000);
            // (It shows something: the mesh applied it, so there is no own look to keep.)
            b.m().bs.look.as_mut().expect("a record").local = false;
            let me = b.m().stack.me();
            b.shared(&e1, Targets::nodes(&[me]).unwrap(), SceneMsg::CATCH_UP | extra, 101, 1_000_000);
            assert_eq!(b.m().bs.group, want);
            assert_eq!(b.m().bs.look.map(|r| r.local), Some(false));
        }
    }

    /// Two parts of a mesh met, each with a gateway that sends catch-ups (HITL, 2026-12-28): one
    /// was 300 s ahead, so its older change was stamped later than the other's newer one, and it
    /// went out before the two times were one. Nor may a gateway that missed a change undo it.
    #[test]
    fn a_catch_up_never_undoes_a_later_change_of_the_group() {
        for (at, extra, kept) in [
            (943, SceneMsg::GROUP, true),  // from another mesh time
            (644, SceneMsg::GROUP, true),  // older than the change known here
            (666, SceneMsg::GROUP, false), // a rounded second apart: the gateway's
            (672, SceneMsg::GROUP, false), // newer
            (644, 0, false),               // firmware that doesn't say whose look it is: as ever
        ] {
            reset_fx();
            let (e1, e2) = (fx_pb(b'1', 0x10), fx_pb(b'2', 0x80));
            let mut b = Member::boot();
            test_fx::MESH_S.with(|c| c.set(Some(667)));
            b.shared(&e2, Targets::All, 0, 0, 1_000_000);
            let g = GroupLook { id: GroupLook::id_of(&e2), at_s: 667 };
            assert_eq!(b.m().bs.group, g);
            test_fx::MESH_S.with(|c| c.set(Some(678)));
            b.catch_up(&e1, at, 0x72);
            b.m().bs.work.scene.as_mut().unwrap().1.flags |= extra;
            b.tick(12_000_000);
            assert_eq!(b.outcome().1, u32::from(kept), "{at} {extra}");
            assert_eq!(b.outcome().0, u8::from(!kept), "{at} {extra}: loaded or not");
            if kept {
                assert_eq!(b.m().bs.group, g, "{at}: still the later change");
            }
        }
    }

    /// The record's file: 1.19.x wrote 40 bytes (no group known then), and reads the first 40
    /// of ours after a downgrade.
    #[test]
    fn the_records_file_loads_across_versions() {
        reset_fx();
        let e1 = fx_pb(b'1', 0x10);
        let l = LocalLook { hash: sha256(&e1), local: true, at_s: 161 };
        let g = GroupLook { id: [7; 8], at_s: 101 };
        assert_eq!(decode_record(&l.encode()), (Some(l), GroupLook::default()));
        let b = encode_record(&l, &g);
        assert_eq!(decode_record(&b), (Some(l), g));
        assert_eq!(LocalLook::decode(&b[..40]), Some(l), "an older firmware's read");
        // An old file is not written again just for the new part.
        test_fx::LOOK.with(|f| *f.borrow_mut() = l.encode().to_vec());
        test_fx::write(&e1, true);
        let mut m = Member::boot();
        m.tick(1_000_000);
        assert_eq!(m.m().bs.look, Some(l));
        assert_eq!(test_fx::LOOK.with(|f| f.borrow().len()), 40);
    }

    /// The app loads an effect here directly and shares it with the others (skip_gateway), in
    /// a frame that says `activate` differently: the same effect, so the group's.
    #[test]
    fn a_groups_id_is_the_effect_not_how_it_is_loaded() {
        let a = frame(21, |e| {
            e.bytes(1, b"rain");
            e.bytes(2, &[0x46; 300]);
            e.u(3, 1);
        });
        let b = frame(21, |e| {
            e.bytes(1, b"rain");
            e.bytes(2, &[0x46; 300]);
        });
        let other = frame(21, |e| {
            e.bytes(1, b"snow");
            e.bytes(2, &[0x46; 300]);
        });
        assert_ne!(sha256(&a), sha256(&b));
        assert_eq!(GroupLook::id_of(&a), GroupLook::id_of(&b));
        assert_ne!(GroupLook::id_of(&a), GroupLook::id_of(&other));
        assert_eq!(GroupLook::id_of(&[0xb2, 0x01, 0]), [0; 8], "no effect: none");
    }

    /// The app loaded the effect on the gateway itself and shares it with the others only
    /// (skip_gateway): the group's look, with one more write of the record. To some lamps
    /// only: theirs, and a failure there queues no catch-up of the group's look.
    #[test]
    fn a_share_that_skips_the_gateway_is_still_the_groups() {
        for group in [true, false] {
            reset_fx();
            let e1 = fx_pb(b'1', 0x10);
            let mut g = Member::boot();
            test_fx::MESH_S.with(|c| c.set(Some(101)));
            test_fx::write(&e1, true);
            g.tick(1_000_000);
            assert_eq!(catch_up_flags(&g.m().bs.group) & SceneMsg::GROUP, 0, "nothing known yet: not said");
            let m = g.m();
            m.stack.scene_s = 101;
            let i = m.blobs.put(&e1, true).expect("room");
            let hash = m.blobs.s[i].hash;
            m.bs.share = Some(Share { op: 0x95, hash, len: e1.len(), lead_ms: 250, at: None, timeout_us: 1, started_us: 0, group, local: false });
            share_apply(m, 0x95, 0, 0, 1_100_000);
            let want = if group { GroupLook { id: GroupLook::id_of(&e1), at_s: 101 } } else { GroupLook::default() };
            assert_eq!(m.bs.group, want);
            assert_eq!(m.bs.share_ops.contains(&0x95), group);
            assert_eq!(catch_up_flags(&m.bs.group) & SceneMsg::GROUP != 0, group);
            assert_eq!(test_fx::LOOK.with(|l| decode_record(&l.borrow()).1), want, "stored");
        }
    }

    /// #2347: what a gateway that knows no group look (its record is 1.19.x's) hands out after a
    /// restart carries its own effect's time. Not one from before the mesh's clock started again.
    #[test]
    fn a_restarted_gateways_catch_up_has_its_records_time() {
        for (synced_s, want) in [(900, 101), (20, 0)] {
            let mut gw = Lamp::new();
            gw.own(101, &fx_pb(b'1', 0x10));
            gw.off();
            gw.idle(0);
            assert_eq!(catch_up_time(gw.m.as_mut().unwrap().m()), 0, "mesh time unknown");
            gw.idle(synced_s);
            assert_eq!(catch_up_time(gw.m.as_mut().unwrap().m()), want);
            // A scene seen since then counts, as ever.
            gw.m.as_mut().unwrap().m().stack.scene_s = 950;
            assert_eq!(catch_up_time(gw.m.as_mut().unwrap().m()), 950);
        }
    }

    /// #2347: the catch-up of a restarted gateway that says neither whose look it is nor when it
    /// changed (time 0: 1.19.x; its effect's time: this version, on a 1.19.x record).
    #[test]
    fn a_restarted_gateway_does_not_undo_a_newer_look() {
        let (e1, e2) = (fx_pb(b'1', 0x10), fx_pb(b'2', 0x80));
        let catch_up = |b: &mut Lamp, fx: &[u8], change_s: u32| {
            let fx = fx.to_vec();
            b.at(900, |m, t| {
                m.tick(t);
                m.catch_up(&fx, change_s, 0x77);
                m.tick(t + 1000);
                if m.outcome().0 > 0 {
                    test_fx::write(&fx, true);
                }
            });
        };
        for change_s in [0, 101] {
            // This lamp was given its own effect.
            let mut b = Lamp::new();
            b.own(161, &e2);
            catch_up(&mut b, &e1, change_s);
            assert_eq!(b.shows(), &e2[..], "own choice, change_s={change_s}");
        }
        // The group's look changed while the gateway was off.
        let mut b = Lamp::new();
        b.share(301, &e2, Targets::All, 301);
        assert!(b.announces().known());
        catch_up(&mut b, &e1, 0);
        assert_eq!(b.shows(), &e2[..], "the group's change");
        // No time known here either (the mesh's clock started again): the gateway's look.
        let mut b = Lamp::new();
        b.own(5000, &e2);
        b.off();
        catch_up(&mut b, &e1, 0);
        assert_eq!(b.shows(), &e1[..], "both unknown");
        // A change after this lamp's own still reaches it, and a new lamp takes what it gets.
        let mut b = Lamp::new();
        b.own(161, &e2);
        catch_up(&mut b, &e1, 801);
        assert_eq!(b.shows(), &e1[..], "a newer change");
        let mut b = Lamp::new();
        catch_up(&mut b, &e1, 0);
        assert_eq!(b.shows(), &e1[..], "a lamp without an effect");
    }

    /// load_stored_effect for the whole mesh names no bytes: the effect that turns up next is
    /// the group's; much later, or without it, it is the lamp's own.
    #[test]
    fn a_stored_effect_loaded_for_the_whole_mesh_is_the_groups() {
        for (after_us, local) in [(500_000, false), (60_000_000, true)] {
            reset_fx();
            let e1 = fx_pb(b'1', 0x10);
            let mut b = Member::boot();
            test_fx::MESH_S.with(|c| c.set(Some(101)));
            b.tick(1_000_000);
            note_group_control(b.m(), arm::LOAD_STORED_EFFECT, 1_000_000);
            test_fx::write(&e1, true);
            b.tick(1_000_000 + after_us);
            assert_eq!(b.m().bs.look.map(|r| r.local), Some(local));
            assert_eq!(b.m().bs.group.known(), !local);
        }
    }

    /// A deck-A load's fx.pb: submit_effect{effect_id, fxb, activate}; the two effects are the
    /// same size (one program, other constants), as an app's colour change is.
    fn fx_pb(id: u8, colour: u8) -> Vec<u8> {
        let body = [0x0a, 2, b'E', id, 0x12, 4, 0xf0, colour, colour, 0x01, 0x18, 1];
        let mut f = std::vec![0xaa, 0x01, body.len() as u8];
        f.extend_from_slice(&body);
        f
    }

    fn reset_fx() {
        test_fx::FILE.with(|f| f.borrow_mut().clear());
        test_fx::KNOWN.with(|k| k.set(false));
        test_fx::GEN.with(|g| g.set(0));
        test_fx::LOOK.with(|l| l.borrow_mut().clear());
        test_fx::MESH_S.with(|c| c.set(None));
        test_fx::SHARED.with(|c| c.set(true));
        test_fx::UNREAD.with(|u| u.set(false));
        test_fx::CUED.with(|c| c.borrow_mut().clear());
        test_fx::COPY_FAILS.with(|c| c.set(0));
    }

    use splanc_mesh::look::{LookMsg, Verdict};

    /// Several lamps on one test thread: each with its own flash, player and mesh block.
    struct Lamp {
        m: Option<Member>,
        file: Vec<u8>,
        look: Vec<u8>,
        cued: Vec<u8>,
        gen: u32,
        /// Its own clock (us since it was switched on).
        now_us: i64,
    }

    impl Lamp {
        fn new() -> Lamp {
            reset_fx();
            Lamp { m: None, file: Vec::new(), look: Vec::new(), cued: Vec::new(), gen: 0, now_us: 0 }
        }
        fn swap(&mut self) {
            test_fx::FILE.with(|f| core::mem::swap(&mut *f.borrow_mut(), &mut self.file));
            test_fx::LOOK.with(|f| core::mem::swap(&mut *f.borrow_mut(), &mut self.look));
            test_fx::CUED.with(|f| core::mem::swap(&mut *f.borrow_mut(), &mut self.cued));
            self.gen = test_fx::GEN.with(|g| g.replace(self.gen));
            test_fx::KNOWN.with(|k| k.set(true));
        }
        /// `f` on this lamp at mesh second `s` (0: mesh time unknown), then a second of loops.
        fn at(&mut self, s: u32, f: impl FnOnce(&mut Member, i64)) {
            self.swap();
            test_fx::MESH_S.with(|c| c.set(Some(s)));
            let m = self.m.get_or_insert_with(Member::boot);
            self.now_us += 1_000_000;
            f(m, self.now_us);
            for _ in 0..10 {
                self.now_us += 100_000;
                m.tick(self.now_us);
                m.m().bs.dq_n = 0;
                m.m().bs.dq_end = None;
            }
            self.swap();
        }
        fn idle(&mut self, s: u32) {
            self.at(s, |_, _| {});
        }
        /// The mesh switched off (its block freed): only the flash stays. A restart, too.
        fn off(&mut self) {
            self.m = None;
        }
        /// The user picks `fx` on this lamp alone, over its own connection.
        fn own(&mut self, s: u32, fx: &[u8]) {
            self.at(s, |m, t| {
                m.tick(t);
                test_fx::write(fx, true);
            });
        }
        /// The user picks `fx` for the whole mesh on this lamp.
        fn pick_for_all(&mut self, s: u32, fx: &[u8]) {
            self.at(s, |m, t| {
                m.tick(t);
                m.m().stack.scene_s = s;
                lone_share(m.m(), fx);
                test_fx::write(fx, true);
            });
        }
        /// A share from another lamp (its change at `change_s`) switches here at `s`.
        fn share(&mut self, s: u32, fx: &[u8], targets: Targets, change_s: u32) {
            self.at(s, |m, t| {
                m.tick(t);
                m.m().stack.share_at = (splanc_mesh::stack::hash_tag(&sha256(fx)), change_s);
                m.shared(fx, targets, 0, 0, t);
            });
        }
        /// `gw`'s catch-up arrives here: with what `gw` would send (its flags, time, effect).
        fn caught_up_by(&mut self, s: u32, gw: &mut Lamp) {
            let g = gw.m.as_mut().expect("on").m().bs.group;
            assert_eq!(GroupLook::id_of(&gw.file), g.id, "a gateway sends the group's look only");
            let fx = gw.file.clone();
            self.at(s, |m, t| {
                m.tick(t);
                m.catch_up(&fx, g.at_s, 0x77);
                if let Some((_, msg)) = m.m().bs.work.scene.as_mut() {
                    msg.flags |= SceneMsg::GROUP;
                }
                m.tick(t + 1000);
                if m.outcome().0 > 0 {
                    test_fx::write(&fx, true);
                }
            });
        }
        fn announces(&mut self) -> LookMsg {
            self.m.as_mut().expect("on").m().stack.look
        }
        fn shows(&self) -> &[u8] {
            &self.file
        }
    }

    /// Two groups of lamps meet and this one takes the other's time, an hour ahead or behind: how
    /// long ago the changes were stays right, over a restart too, so the newer change still wins.
    #[test]
    fn change_times_move_with_the_clock_when_two_groups_meet() {
        let (e1, e2) = (fx_pb(b'1', 0x10), fx_pb(b'2', 0x10));
        for jump in [3_600i32, -3_600] {
            let at = |s: u32| s.checked_add_signed(jump).unwrap();
            let mut a = Lamp::new();
            a.share(5_000, &e1, Targets::All, 5_000);
            a.own(5_050, &e2);
            let was = a.announces();
            assert!(was.known() && was.at_s != 0 && was.own_s > was.at_s, "{was:?}");
            a.at(at(5_100), |m, _| m.m().stack.look_jump_s = jump);
            let moved = LookMsg { at_s: at(was.at_s), own_s: at(was.own_s), ..was };
            assert_eq!(a.announces(), moved);
            a.idle(at(5_110));
            assert_eq!(a.announces(), moved, "once");
            a.off();
            a.idle(at(5_200));
            assert_eq!(a.announces(), moved, "after a restart");
            // The other group changed 50 s before, or after, this one did.
            for (d, behind) in [(-50i32, false), (50, true)] {
                let other = LookMsg { id: [9; 8], at_s: at(was.at_s).checked_add_signed(d).unwrap(), own_s: 0 };
                assert_eq!(moved.against(&other) == splanc_mesh::look::Verdict::Behind, behind, "{jump} {d}");
            }
        }
    }

    /// `lm_mesh_scene_cued`'s frames: store_scene (`body`), cue_scene (`name`).
    fn scene(name: &[u8], body: &[u8]) -> Vec<u8> {
        let mut v = Vec::new();
        for f in [body, name] {
            v.extend_from_slice(&(f.len() as u16).to_be_bytes());
            v.extend_from_slice(f);
        }
        v
    }

    /// What `gw` makes of what `o` announces.
    fn sees(gw: &mut Lamp, o: &mut Lamp) -> Verdict {
        gw.announces().against(&o.announces())
    }

    fn effects() -> (Vec<u8>, Vec<u8>, Vec<u8>) {
        (fx_pb(b'1', 0x10), fx_pb(b'2', 0x80), fx_pb(b'3', 0x40))
    }

    /// Two lamps showing `e1` for the group since mesh second 100.
    fn pair(e1: &[u8]) -> (Lamp, Lamp) {
        let (mut a, mut b) = (Lamp::new(), Lamp::new());
        a.pick_for_all(100, e1);
        b.share(103, e1, Targets::All, 100);
        assert_eq!(sees(&mut a, &mut b), Verdict::Leave);
        assert_eq!(a.announces(), b.announces(), "the change's time is the gateway's, on both");
        (a, b)
    }

    #[test]
    fn a_missed_change_is_seen_and_healed() {
        let (e1, e2, _) = effects();
        let (mut a, mut b) = pair(&e1);
        a.pick_for_all(200, &e2);
        b.idle(220);
        assert_eq!(sees(&mut a, &mut b), Verdict::Missed);
        assert_eq!(sees(&mut b, &mut a), Verdict::Behind, "the lamp that missed it never sends its old one");
        b.caught_up_by(230, &mut a);
        assert_eq!(b.shows(), e2);
        assert_eq!(sees(&mut a, &mut b), Verdict::Leave, "and not again");
        assert_eq!(sees(&mut b, &mut a), Verdict::Leave);
    }

    /// The mesh switched off and on (a phone needed the memory), on either lamp or both: the
    /// gateway's list of changes is gone, the records are not.
    #[test]
    fn a_mesh_switched_off_and_on_still_finds_it() {
        let (e1, e2, _) = effects();
        for who in 1..4 {
            let (mut a, mut b) = pair(&e1);
            a.pick_for_all(200, &e2);
            for (k, l) in [(1, &mut a), (2, &mut b)] {
                if who & k != 0 {
                    l.off();
                    l.idle(0);
                }
                l.idle(300);
            }
            assert_eq!(sees(&mut a, &mut b), Verdict::Missed, "{who}");
            assert_eq!(sees(&mut b, &mut a), Verdict::Behind, "{who}");
        }
    }

    #[test]
    fn a_lamp_off_for_a_week_takes_the_groups_and_never_sends_its_own() {
        let (e1, e2, e3) = effects();
        let (mut a, mut b) = pair(&e1);
        b.own(150, &e3);
        b.off();
        a.pick_for_all(200, &e2);
        a.idle(605_000);
        b.idle(0);
        b.idle(605_010);
        assert_eq!(sees(&mut b, &mut a), Verdict::Behind);
        assert_eq!(sees(&mut a, &mut b), Verdict::Missed);
        b.caught_up_by(605_020, &mut a);
        assert_eq!(b.shows(), e2);
    }

    /// Every lamp on one switch: a change, all off and on (mesh time starts again near 0), a
    /// change that one lamp misses. The records' times from before must not win.
    #[test]
    fn a_change_after_every_lamp_lost_power_wins() {
        let (e1, e2, e3) = effects();
        for own in [false, true] {
            let (mut a, mut b) = (Lamp::new(), Lamp::new());
            a.pick_for_all(900_000, &e1);
            b.share(900_002, &e1, Targets::All, 900_000);
            if own {
                b.own(900_100, &e3);
            }
            for l in [&mut a, &mut b] {
                l.off();
                l.now_us = 0;
                l.idle(0);
                l.idle(12);
            }
            assert_eq!(sees(&mut a, &mut b), Verdict::Leave, "nothing changed since");
            a.pick_for_all(60, &e2);
            b.idle(75);
            assert_eq!(sees(&mut a, &mut b), Verdict::Missed, "own={own}");
            assert_ne!(sees(&mut b, &mut a), Verdict::Missed, "own={own}: the old look is never sent");
            b.caught_up_by(80, &mut a);
            assert_eq!(b.shows(), e2, "own={own}");
        }
    }

    /// #2401: a lamp restarts beside a running group. It hears nobody at first, founds its own
    /// mesh time near 0, and reaches the group's time only when the link comes up 8 to 15 s
    /// later. The look it picked itself, newer than the group's change, stays its own: the
    /// gateway must not send it the group's older look.
    #[test]
    fn a_lamp_restarted_beside_a_running_group_keeps_its_newer_look() {
        let (e1, _, e3) = effects();
        for link_s in [8u32, 15] {
            let (mut a, mut b) = pair(&e1);
            b.own(400, &e3);
            a.idle(410);
            assert_eq!(sees(&mut a, &mut b), Verdict::Leave, "before the restart");
            b.off();
            b.now_us = 0;
            b.idle(0);
            // Its own time, founded alone, runs until the link comes up; then the group's.
            test_fx::SHARED.with(|c| c.set(false));
            b.idle(2);
            b.idle(link_s - 4);
            assert_eq!(b.m.as_mut().unwrap().m().bs.look.map(|r| r.at_s), Some(400), "link at {link_s} s: kept, not judged");
            test_fx::SHARED.with(|c| c.set(true));
            a.idle(430);
            b.idle(432);
            let v = sees(&mut a, &mut b);
            assert_eq!(b.m.as_mut().unwrap().m().bs.look.map(|r| r.at_s), Some(400), "link at {link_s} s: on the group's time");
            if v == Verdict::Missed {
                b.caught_up_by(440, &mut a);
            }
            assert_eq!(b.shows(), &e3[..], "link at {link_s} s: the gateway saw {v:?}");
            assert_eq!(v, Verdict::Leave, "link at {link_s} s");
        }
    }

    /// #2401, the group's change: the restarted lamp knows a newer change of the group than the
    /// gateway, which missed it. Its time must still win once the link is up.
    #[test]
    fn a_lamp_restarted_beside_a_running_group_keeps_its_newer_group_change() {
        let (e1, e2, _) = effects();
        for link_s in [8u32, 15] {
            let (mut a, mut b) = pair(&e1);
            b.pick_for_all(400, &e2);
            a.idle(410);
            assert_eq!(sees(&mut a, &mut b), Verdict::Behind, "before the restart: a missed it");
            b.off();
            b.now_us = 0;
            b.idle(0);
            test_fx::SHARED.with(|c| c.set(false));
            b.idle(2);
            b.idle(link_s - 4);
            assert_eq!(b.announces().at_s, 400, "link at {link_s} s: kept while its time is its own");
            test_fx::SHARED.with(|c| c.set(true));
            a.idle(430);
            b.idle(432);
            let v = sees(&mut a, &mut b);
            if v == Verdict::Missed {
                b.caught_up_by(440, &mut a);
            }
            assert_eq!(b.shows(), &e2[..], "link at {link_s} s: the gateway saw {v:?}");
            assert_eq!(v, Verdict::Behind, "link at {link_s} s: the gateway knows it missed the change");
        }
    }

    /// #2401, aa28's review: two lamps restart together beside a running group (one switched
    /// socket). They meet each other first, on a time they founded near 0, so their time is
    /// shared before the link to the group comes up.
    #[test]
    fn two_lamps_restarted_together_beside_a_running_group_keep_their_newer_group_change() {
        let (e1, e2, _) = effects();
        for link_s in [8u32, 15] {
            let (mut a, mut b) = pair(&e1);
            b.pick_for_all(400, &e2);
            a.idle(410);
            b.off();
            b.now_us = 0;
            b.idle(0);
            test_fx::SHARED.with(|c| c.set(true)); // met its socket mate
            b.idle(2);
            b.idle(link_s - 4);
            assert_eq!(b.announces().at_s, 400, "link at {link_s} s: kept on a time founded just now");
            a.idle(430);
            b.idle(432);
            let v = sees(&mut a, &mut b);
            if v == Verdict::Missed {
                b.caught_up_by(440, &mut a);
            }
            assert_eq!(b.shows(), &e2[..], "link at {link_s} s: the gateway saw {v:?}");
        }
    }

    /// #2401, aa28's review: while every lamp's kept times still wait (a power cut to all), a new
    /// member's catch-up carries the gateway's time from before the cut. It counts as unknown.
    #[test]
    fn a_catch_up_from_before_a_power_cut_to_all_counts_as_unknown() {
        let (e1, _, _) = effects();
        let mut a = Lamp::new();
        a.pick_for_all(900_000, &e1);
        a.off();
        a.now_us = 0;
        a.idle(0);
        test_fx::SHARED.with(|c| c.set(true));
        a.idle(10);
        assert_eq!(a.m.as_mut().unwrap().m().bs.group.at_s, 900_000, "still waiting");
        let mut c = Lamp::new();
        c.idle(14);
        c.caught_up_by(15, &mut a);
        assert_eq!(c.shows(), &e1[..]);
        assert_eq!(c.m.as_mut().unwrap().m().bs.group.at_s, 0, "unknown, not later than every change");
    }

    /// The same for the group's scene (aa28's review): its time, set on the group's look once the
    /// scene is cued, counts as unknown when it is later than now; a time from before now stays.
    #[test]
    fn a_scene_catch_up_from_before_a_power_cut_to_all_counts_as_unknown() {
        for (change_s, want) in [(900_000u32, 0u32), (12, 12)] {
            reset_fx();
            test_fx::MESH_S.with(|c| c.set(Some(15)));
            test_fx::KNOWN.with(|k| k.set(true)); // (this fixture's effect known: no wait)
            let mut b = Member::boot();
            b.tick(500_000);
            // The group's scene: its frames alone, not an effect.
            b.catch_up(&scene(b"the group's", b"x"), change_s, 0x73);
            b.m().bs.work.scene.as_mut().unwrap().1.flags |= SceneMsg::GROUP;
            b.tick(1_000_000);
            assert_eq!(b.m().bs.group_scene.map(|(_, at)| at), Some(want), "change_s {change_s}");
        }
    }

    /// #2401: a jump reported while the kept times still wait does not move them (they were never
    /// on this lamp's own time).
    #[test]
    fn a_jump_while_the_kept_times_wait_leaves_them() {
        let (e1, e2, _) = effects();
        let (mut a, mut b) = pair(&e1);
        b.pick_for_all(400, &e2);
        a.idle(410);
        b.off();
        b.now_us = 0;
        b.idle(0);
        test_fx::SHARED.with(|c| c.set(false));
        b.idle(2);
        let before = b.announces();
        b.m.as_mut().unwrap().m().stack.look_jump_s = 420;
        b.idle(3);
        assert_eq!(b.announces(), before, "not moved");
        assert!(b.m.as_mut().unwrap().m().bs.look_pending);
        test_fx::SHARED.with(|c| c.set(true));
        b.idle(432);
        assert_eq!(b.announces().at_s, 400, "judged on the shared time: kept");
    }

    /// A look picked while a lamp runs alone after a restart is dated on the lamp's own clock, and
    /// stays so when the lamp steps to the group's time: on rejoining, the group's older change
    /// counts as newer and replaces it (#2425; main has it too).
    #[test]
    #[ignore = "#2425"]
    fn a_pick_made_alone_after_a_restart_survives_rejoining() {
        let (e1, e2, e3) = effects();
        let (mut a, mut b) = pair(&e1);
        b.off();
        a.pick_for_all(400, &e2);
        a.idle(410);
        b.now_us = 0;
        b.idle(0);
        test_fx::SHARED.with(|c| c.set(false));
        b.idle(5);
        b.own(20, &e3);
        test_fx::SHARED.with(|c| c.set(true));
        a.idle(430);
        b.idle(432);
        let v = sees(&mut a, &mut b);
        if v == Verdict::Missed {
            b.caught_up_by(440, &mut a);
        }
        assert_eq!(b.shows(), &e3[..], "the user's pick at 20 s on its own clock (after the group's change): gateway saw {v:?}");
    }

    /// #2401's limits. Every lamp lost power and each founds a time of its own first: the
    /// records' old times are still caught once they share one, so a change from now on wins.
    /// And a lamp that stays alone changes its look as ever, its kept times judged then.
    #[test]
    fn kept_times_are_judged_once_the_time_is_shared_or_the_look_changes() {
        let (e1, e2, e3) = effects();
        let (mut a, mut b) = (Lamp::new(), Lamp::new());
        a.pick_for_all(900_000, &e1);
        b.share(900_002, &e1, Targets::All, 900_000);
        for l in [&mut a, &mut b] {
            l.off();
            l.now_us = 0;
            l.idle(0);
        }
        test_fx::SHARED.with(|c| c.set(false));
        for l in [&mut a, &mut b] {
            l.idle(3);
        }
        assert_eq!(b.announces().at_s, 900_000, "alone: not judged yet");
        test_fx::SHARED.with(|c| c.set(true));
        for l in [&mut a, &mut b] {
            l.idle(12);
        }
        assert_eq!(b.announces().at_s, 900_000, "a shared time founded just now: not judged yet");
        for l in [&mut a, &mut b] {
            l.idle(FRESH_S);
        }
        assert_eq!(b.announces().at_s, 0, "on a shared time: later than now, so from before");
        a.pick_for_all(60, &e2);
        b.idle(75);
        assert_eq!(sees(&mut a, &mut b), Verdict::Missed);
        b.caught_up_by(80, &mut a);
        assert_eq!(b.shows(), e2);

        // Alone for good: its own pick is recorded, and the kept time is judged with it.
        let mut c = Lamp::new();
        c.pick_for_all(900_000, &e1);
        c.off();
        c.now_us = 0;
        c.idle(0);
        test_fx::SHARED.with(|x| x.set(false));
        c.idle(5);
        c.own(20, &e3);
        let r = c.m.as_mut().unwrap().m().bs.look;
        assert!(r.is_some_and(|r| r.local && r.hash == sha256(&e3) && r.at_s == 20), "{r:?}");
        assert_eq!(c.announces().at_s, 0, "the group's time from before: judged with the change");
        assert!(!c.m.as_mut().unwrap().m().bs.look_pending);
        test_fx::SHARED.with(|x| x.set(true));
    }

    /// An effect picked here before mesh time was known gets its real time once it is.
    #[test]
    fn a_pick_before_the_first_sync_is_dated_at_the_sync() {
        let (e1, e2, e3) = effects();
        for (change_s, stays) in [(480, true), (498, false)] {
            let (mut a, mut b) = pair(&e1);
            b.off();
            b.idle(0);
            b.own(0, &e3);
            for _ in 0..4 {
                b.idle(0);
            }
            b.idle(500);
            let at = b.announces().own_s;
            assert!((485..=495).contains(&at), "picked about 10 s ago: {at}");
            a.pick_for_all(change_s, &e2);
            assert_eq!(sees(&mut a, &mut b) == Verdict::Leave, stays, "{change_s}");
        }
    }

    /// The user gives one lamp another effect after the group's last change, directly or
    /// through the mesh: it stays, and nobody gets it, whichever lamp is the gateway.
    #[test]
    fn one_lamps_own_effect_stays_and_never_spreads() {
        let (e1, e2, e3) = effects();
        for through_mesh in [false, true] {
            for restart in [false, true] {
                let (mut a, mut b) = pair(&e1);
                if through_mesh {
                    b.share(150, &e3, Targets::nodes(&[0x42]).unwrap(), 0);
                } else {
                    b.own(150, &e3);
                }
                if restart {
                    b.off();
                    b.idle(0);
                }
                b.idle(160);
                let what = (through_mesh, restart);
                assert_eq!(b.shows(), e3, "{what:?}");
                assert_eq!(sees(&mut a, &mut b), Verdict::Leave, "{what:?}: not pulled back");
                assert_eq!(sees(&mut b, &mut a), Verdict::Leave, "{what:?}: not spread");
                // The group's next change is for it too.
                a.pick_for_all(300, &e2);
                b.idle(320);
                assert_eq!(sees(&mut a, &mut b), Verdict::Missed, "{what:?}");
                b.caught_up_by(330, &mut a);
                assert_eq!(b.shows(), e2, "{what:?}");
            }
        }
    }

    /// Older firmware announces nothing: no conclusion, either way.
    #[test]
    fn older_firmware_is_left_alone() {
        let (e1, ..) = effects();
        let (mut a, _) = pair(&e1);
        assert_eq!(a.announces().against(&LookMsg::default()), Verdict::Leave);
        assert_eq!(LookMsg::default().against(&a.announces()), Verdict::Leave);
    }

    /// A scene for the whole mesh: every lamp shows its own entry of it, all know the same
    /// scene. One that missed the next scene is seen; its entry is never taken for the group's.
    #[test]
    fn a_scene_is_compared_as_a_whole_not_by_entry() {
        let (e1, e2, e3) = effects();
        let (s1, s1b, s2) = (scene(b"one", b"entries"), scene(b"one", b"edited"), scene(b"two", b"entries"));
        let cue = |l: &mut Lamp, s: u32, scene: &[u8], entry: &[u8]| {
            l.at(s, |m, t| {
                m.tick(t);
                note_group_control(m.m(), arm::CUE_SCENE, t);
                test_fx::CUED.with(|c| *c.borrow_mut() = scene.to_vec());
                test_fx::write(entry, true);
            });
        };
        let (mut a, mut b) = pair(&e1);
        cue(&mut a, 200, &s1, &e2);
        cue(&mut b, 201, &s1, &e3);
        assert_eq!(sees(&mut a, &mut b), Verdict::Leave, "the same scene");
        assert_eq!(sees(&mut b, &mut a), Verdict::Leave);
        // An edit stored under the cue: still the group's scene, not this lamp's own.
        a.cued = s1b.clone();
        assert_eq!(scene_id(&s1b), a.announces().id);
        a.idle(250);
        assert_eq!(sees(&mut a, &mut b), Verdict::Leave);
        // The same scene again, much later: a lamp that shows something since missed that.
        cue(&mut a, 280, &s1b, &e2);
        assert_eq!(sees(&mut a, &mut b), Verdict::Missed);
        cue(&mut a, 300, &s2, &e1);
        b.idle(320);
        assert_eq!(sees(&mut a, &mut b), Verdict::Missed);
        assert_ne!(sees(&mut b, &mut a), Verdict::Missed);
    }

    /// A scene cued earlier for this lamp only, then one for the whole mesh: the new one is
    /// the group's (the first loops after the control still see the old one).
    #[test]
    fn a_lamps_own_scene_is_not_the_groups() {
        let (e1, ..) = effects();
        let mut a = Lamp::new();
        a.pick_for_all(100, &e1);
        a.cued = scene(b"its own", b"x");
        let g = a.announces().id;
        a.idle(150);
        assert_eq!(a.announces().id, g, "a cue for one lamp changes nothing for the group");
        a.at(200, |m, t| {
            note_group_control(m.m(), arm::CUE_SCENE, t);
            m.tick(t);
            m.tick(t + 1000);
            assert_eq!(m.m().bs.group.id, g, "not dispatched yet");
            test_fx::CUED.with(|c| *c.borrow_mut() = scene(b"the group's", b"x"));
        });
        assert_eq!(a.announces().id, scene_id(&scene(b"the group's", b"x")));
        assert_eq!(a.announces().at_s, 200);
    }

    fn stored_record() -> Option<LocalLook> {
        test_fx::LOOK.with(|l| decode_record(&l.borrow()).0)
    }

    /// A lamp off for a week: its record (E1, set at 101) doesn't match fx.pb (E2: a power
    /// cut took E2's record with it). The record doesn't count (#1991) and E2, found on the
    /// flash, gets no time, with mesh time synced or not: any catch-up of the group's look
    /// applies (the old effect is never pushed onto the group, nor kept against it).
    #[test]
    fn a_record_of_another_effect_is_removed_and_the_effect_found_gets_no_time() {
        for synced in [None, Some(400u32)] {
            for change_s in [500u32, 300, 50] {
                reset_fx();
                let (e1, e2, e3) = (fx_pb(b'1', 0x10), fx_pb(b'2', 0x80), fx_pb(b'3', 0x40));
                let old = LocalLook { hash: sha256(&e1), local: true, at_s: 101 };
                test_fx::LOOK.with(|l| *l.borrow_mut() = old.encode().to_vec());
                test_fx::MESH_S.with(|c| c.set(synced));
                test_fx::write(&e2, true);
                let mut b = Member::boot();
                b.tick(1_000_000);
                let rec = b.m().bs.look.expect("a record");
                assert!(rec.hash == sha256(&e2) && rec.at_s == 0, "{synced:?}: {rec:?}");
                assert_eq!(stored_record(), Some(rec), "the other effect's record is gone");
                b.catch_up(&e3, change_s, 0x60);
                b.tick(2_000_000);
                assert_eq!(b.outcome(), (1, 0), "{synced:?}: a catch-up of a change at {change_s} applies");
            }
        }
    }

    /// No record at all, mesh time already synced at the start: the effect found gets no time
    /// either (only a real load gets the current time).
    #[test]
    fn an_effect_found_at_the_start_never_gets_the_current_time() {
        reset_fx();
        let (e1, e2) = (fx_pb(b'1', 0x10), fx_pb(b'2', 0x80));
        test_fx::MESH_S.with(|c| c.set(Some(400)));
        test_fx::write(&e2, true);
        let mut b = Member::boot();
        b.tick(1_000_000);
        assert_eq!(b.m().bs.look.map(|r| r.at_s), Some(0));
        b.catch_up(&e1, 300, 0x63);
        b.tick(2_000_000);
        assert_eq!(b.outcome(), (1, 0));
    }

    /// Two lamps with different effects, both with time 0 (nobody knows when either came):
    /// the member takes the gateway's look once, as the mesh's (its record then names it,
    /// with no claim of its own), and the same catch-up again, or after a restart of the
    /// member, sends nothing back and loads nothing again.
    #[test]
    fn two_lamps_with_time_0_settle_on_one_look() {
        reset_fx();
        let (gw, mine) = (fx_pb(b'G', 0x10), fx_pb(b'M', 0x80));
        test_fx::write(&mine, true);
        let mut b = Member::boot();
        b.tick(1_000_000);
        assert_eq!(b.m().bs.look.map(|r| (r.local, r.at_s)), Some((true, 0)));
        b.catch_up(&gw, 0, 0x64); // the gateway's look, time 0 too
        b.tick(2_000_000);
        assert_eq!(b.outcome(), (1, 0), "applied once");
        // The load lands (the render task took it): fx.pb is the gateway's, from the mesh.
        b.m().bs.mesh_fx = Some(MeshFx { hash: sha256(&gw), change_s: Some(0), group: true });
        test_fx::write(&gw, true);
        b.tick(3_000_000);
        let rec = b.m().bs.look.expect("a record");
        assert!(rec.hash == sha256(&gw) && !rec.local, "{rec:?}");
        b.m().bs.dq_n = 0;
        b.catch_up(&gw, 0, 0x65);
        b.tick(4_000_000);
        assert_eq!(b.outcome().0, 0, "already showing it: nothing loaded again");
        drop(b);
        let mut b = Member::boot(); // a restart of the member
        b.tick(5_000_000);
        assert_eq!(b.m().bs.look, Some(rec), "its record (it names fx.pb) counts");
        b.catch_up(&gw, 0, 0x66);
        b.tick(6_000_000);
        assert_eq!(b.outcome().0, 0, "after a restart: nothing loaded again");
    }

    /// The effect changes here while the mesh time is lost (the mesh paused): the record's
    /// time is the last synced second this run saw, so the change wins against looks older
    /// than that (it was always set to 0 before: any catch-up replaced it).
    #[test]
    fn a_change_while_the_mesh_time_is_lost_keeps_the_last_synced_second() {
        for (change_s, want) in [(150u32, (0u8, 1u32)), (260, (1, 0))] {
            reset_fx();
            let (e1, e2) = (fx_pb(b'1', 0x10), fx_pb(b'2', 0x80));
            let mut b = Member::boot();
            test_fx::write(&[], true); // no effect yet, and fx.pb's counter known
            b.tick(500_000); // the first look at fx.pb (none yet): e1 below is a real load
            test_fx::MESH_S.with(|c| c.set(Some(200)));
            test_fx::write(&e1, true);
            b.tick(1_000_000);
            assert_eq!(b.m().bs.look.map(|r| r.at_s), Some(200));
            test_fx::MESH_S.with(|c| c.set(Some(230)));
            b.tick(1_500_000);
            test_fx::MESH_S.with(|c| c.set(None));
            test_fx::write(&e2, true);
            b.tick(2_000_000);
            let rec = b.m().bs.look.expect("a record");
            assert!(rec.hash == sha256(&e2) && rec.at_s == 230, "{rec:?}");
            b.catch_up(&e1, change_s, 0x61);
            b.tick(3_000_000);
            assert_eq!(b.outcome(), want, "a catch-up of a change at {change_s}");
        }
    }

    /// A share this member heard of before its user chose something else isn't loaded over that
    /// choice, also when the choice came between the fetch and the switch (two messages, whose
    /// op ids differ in the top bit). One heard of after it is.
    #[test]
    fn a_share_older_than_the_users_choice_is_not_staged() {
        reset_fx();
        let (e1, e2) = (fx_pb(b'1', 0x10), fx_pb(b'2', 0x80));
        test_fx::write(&e2, true);
        let mut b = Member::boot();
        let share = |b: &mut Member, op: u32, flags: u8| {
            let m = b.m();
            let i = m.blobs.held(&sha256(&e1)).unwrap_or_else(|| m.blobs.put(&e1, false).expect("room"));
            let mut blobs = [([0u8; 32], 0u16); splanc_mesh::blob::SCENE_BLOBS];
            blobs[0] = (m.blobs.s[i].hash, e1.len() as u16);
            m.bs.work.scene = Some((7, SceneMsg { op_id: op, flags, apply_at: 9_000, targets: Targets::All, n: 1, blobs }));
        };
        let staged = || test_fx::STAGE_SINCE.with(|c| c.take());
        staged();
        share(&mut b, 0x8000_0061, SceneMsg::WANT_REPLY);
        b.tick(1_000_000);
        test_fx::CHOSE.with(|c| c.set([2_000_000, i64::MIN]));
        b.m().stack.share_at = (splanc_mesh::stack::hash_tag(&sha256(&e1)), 77);
        share(&mut b, 0x61, SceneMsg::APPLY);
        b.tick(3_000_000);
        assert_eq!((staged(), b.m().bs.dq_n), (None, 0), "neither staged nor loaded");
        assert_eq!(b.m().bs.group.id, GroupLook::id_of(&e1), "the group's look all the same");
        assert_eq!(b.m().bs.group.at_s, 77, "since the share's own time");
        share(&mut b, 0x62, SceneMsg::APPLY);
        b.tick(4_000_000);
        assert_eq!(staged(), Some(4_000_000), "sent after the choice");
        test_fx::CHOSE.with(|c| c.set([i64::MIN; 2]));
    }

    /// No time known at all (no record, never synced): as before, the record has no time and
    /// a catch-up applies.
    #[test]
    fn a_first_record_without_any_time_has_none() {
        reset_fx();
        let (e1, e2) = (fx_pb(b'1', 0x10), fx_pb(b'2', 0x80));
        test_fx::write(&e2, true);
        let mut b = Member::boot();
        b.tick(1_000_000);
        assert_eq!(b.m().bs.look.map(|r| r.at_s), Some(0));
        b.catch_up(&e1, 50, 0x62);
        b.tick(2_000_000);
        assert_eq!(b.outcome(), (1, 0));
    }

    /// fx.pb is there but can't be read now (no heap): the record stays (it was dropped, as
    /// if there were no effect, losing the ordering rule's time), and is made once it reads.
    #[test]
    fn an_unreadable_fx_pb_keeps_the_record() {
        reset_fx();
        let (e1, e2) = (fx_pb(b'1', 0x10), fx_pb(b'2', 0x80));
        let old = LocalLook { hash: sha256(&e1), local: true, at_s: 101 };
        test_fx::LOOK.with(|l| *l.borrow_mut() = old.encode().to_vec());
        test_fx::write(&e1, true);
        let mut b = Member::boot();
        b.tick(1_000_000);
        assert_eq!(b.m().bs.look, Some(old));
        test_fx::MESH_S.with(|c| c.set(Some(300)));
        test_fx::write(&e2, true);
        test_fx::UNREAD.with(|u| u.set(true));
        b.tick(2_000_000);
        // Not again every tick while it can't be read (short of memory each try costs the
        // loop): once per LOOK_POLL_US.
        let reads = test_fx::READS.with(|r| r.get());
        for t in 1..10 {
            b.tick(2_000_000 + t * 100_000);
        }
        assert_eq!(test_fx::READS.with(|r| r.get()), reads, "no tries within LOOK_POLL_US");
        b.tick(3_000_000);
        assert!(test_fx::READS.with(|r| r.get()) > reads, "tried again after LOOK_POLL_US");
        assert_eq!(b.m().bs.look, Some(old));
        assert_eq!(stored_record(), Some(old), "not removed");
        test_fx::UNREAD.with(|u| u.set(false));
        b.tick(4_000_000);
        let rec = b.m().bs.look.expect("a record");
        assert!(rec.hash == sha256(&e2) && rec.at_s == 300, "{rec:?}");
    }

    /// The local-look record hashes fx.pb off the file in pieces: a 4,011 B effect (16
    /// pieces) is recorded with the right hash and no blob slot taken for it (a copy wanted a
    /// 4 KB heap block, which 560+560 with the mesh on didn't have: HITL 12-28).
    #[test]
    fn the_local_look_hashes_a_large_fx_pb_without_a_copy() {
        reset_fx();
        let mut big = std::vec![0xaa, 0x01];
        let body = 4011 - 4;
        big.extend_from_slice(&[(body as u8) | 0x80, (body >> 7) as u8]);
        big.extend((0..body).map(|i| (i * 7) as u8));
        assert_eq!(big.len(), 4011);
        let mut b = Member::boot();
        let allocs0 = b.m().blobs.stats.allocs;
        test_fx::write(&big, true);
        b.tick(1_000_000);
        let rec = b.m().bs.look.expect("a record");
        assert!(rec.local && rec.hash == sha256(&big), "{rec:?}");
        assert_eq!(b.m().blobs.stats.allocs, allocs0, "no blob slot for the hash");
        assert!(!b.m().bs.look_unread);
    }

    #[test]
    fn a_session_catch_up_keeps_a_same_size_local_load() {
        reset_fx();
        let (e1, e2) = (fx_pb(b'1', 0x10), fx_pb(b'2', 0x80));
        assert_eq!(e1.len(), e2.len());
        let mut b = Member::boot();
        // The mesh shared E1 at mesh second 100: applied here, persisted as fx.pb.
        test_fx::MESH_S.with(|c| c.set(Some(101)));
        b.m().bs.mesh_fx = Some(MeshFx { hash: sha256(&e1), change_s: None, group: true });
        test_fx::write(&e1, true);
        b.tick(1_000_000);
        assert_eq!(b.m().bs.look.map(|r| r.local), Some(false));
        // The app loads E2 on this fixture directly at 160 (same size as E1).
        test_fx::MESH_S.with(|c| c.set(Some(161)));
        test_fx::write(&e2, true);
        b.tick(2_000_000);
        // A new app session on the gateway: a catch-up of its look (E1, changed at 101).
        b.catch_up(&e1, 101, 0x51);
        b.tick(3_000_000);
        assert_eq!(b.outcome(), (0, 1), "the newer local E2 stays, by the ordering rule");
        let rec = b.m().bs.look.expect("a record");
        assert!(rec.local && rec.hash == sha256(&e2) && rec.at_s == 161, "{rec:?}");
    }

    #[test]
    fn a_p4_boot_catch_up_waits_for_the_front_ends_copy_of_fx_pb() {
        reset_fx();
        let (e1, e2) = (fx_pb(b'1', 0x10), fx_pb(b'2', 0x80));
        // Before the reboot: E2 loaded here at 161, recorded (on the C6's flash).
        let rec = LocalLook { hash: sha256(&e2), local: true, at_s: 161 };
        test_fx::LOOK.with(|l| *l.borrow_mut() = rec.encode().to_vec());
        // The P4 boots and restores E2; its front end's copy of fx.pb isn't current yet.
        test_fx::FILE.with(|f| *f.borrow_mut() = e2.clone());
        test_fx::KNOWN.with(|k| k.set(false));
        let mut b = Member::boot();
        b.tick(500_000);
        // The gateway catches the rejoined member up to E1 (changed at 101) at once.
        b.catch_up(&e1, 101, 0x52);
        b.tick(1_000_000);
        b.tick(2_000_000);
        assert_eq!(b.outcome(), (0, 0), "nothing applied while fx.pb is unknown");
        // The front end's copy comes in (the link came up, the copy was fetched).
        test_fx::KNOWN.with(|k| k.set(true));
        test_fx::GEN.with(|g| g.set(1));
        b.tick(4_500_000);
        assert_eq!(b.outcome(), (0, 1), "the local E2 stays");
        assert!(b.m().bs.work.scene.is_none());
    }

    #[test]
    fn a_catch_up_never_waits_forever_for_fx_pb() {
        reset_fx();
        let (e1, e2) = (fx_pb(b'1', 0x10), fx_pb(b'2', 0x80));
        let rec = LocalLook { hash: sha256(&e2), local: true, at_s: 161 };
        test_fx::LOOK.with(|l| *l.borrow_mut() = rec.encode().to_vec());
        let mut b = Member::boot();
        b.catch_up(&e1, 101, 0x53);
        let mut t = 1_000_000;
        while t < 1_000_000 + CATCHUP_WAIT_US {
            b.tick(t);
            assert_eq!(b.outcome(), (0, 0));
            t += 500_000;
        }
        // The copy never came: the catch-up applies as before (the gateway's look shows;
        // nothing goes dark, nothing waits on).
        b.tick(t + 500_000);
        assert_eq!(b.outcome(), (1, 0));
        assert!(b.m().bs.work.scene.is_none());
    }

    #[test]
    fn a_c6_player_catch_up_is_not_delayed() {
        reset_fx();
        let (e1, e2) = (fx_pb(b'1', 0x10), fx_pb(b'2', 0x80));
        // A C6 player reads its own fx.pb: always known. No record: the old rule applies, now.
        test_fx::write(&e2, true);
        let mut b = Member::boot();
        b.catch_up(&e1, 101, 0x54);
        b.tick(1_000_000);
        assert_eq!(b.outcome(), (1, 0));
    }

    #[test]
    fn a_timed_share_stops_fetching_before_its_time() {
        // 2 s ahead: fetch until 150 ms before it.
        assert_eq!(fetch_until(12_000_000, 12_000, Some(10_000)), 1_850_000);
        // Never more than asked, never under 200 ms (then members load late, and say so).
        assert_eq!(fetch_until(1_000_000, 60_000, Some(10_000)), 1_000_000);
        assert_eq!(fetch_until(12_000_000, 10_050, Some(10_000)), 200_000);
        assert_eq!(fetch_until(12_000_000, 5_000, Some(10_000)), 200_000);
        // No show clock here: the usual fetch window.
        assert_eq!(fetch_until(12_000_000, 5_000, None), 12_000_000);
    }
}
