//! LED groups on the device, part 2: group modules and linking (docs/design/led-groups.md
//! §3.7, feature "fx_link"). A submodule of ffi.rs (it reaches the decks and FX_ARENA).
//!
//! **Arena.** Each deck's FX_ARENA slice is `[buffers][link region][memo cache]`. The link
//! region is what `ledmapper_fx_vm::link::link` bakes: a header, one bind per import slot,
//! the per-LED lanes and (only when a slot runs live) a copy of the module. Lanes come out
//! of the arena the effect already owns: no new static RAM. The region is position
//! independent (lane offsets are relative to it), so when the deck's buffers grow or its
//! slice shrinks it is moved, not re-baked; only when it no longer fits is it baked again.
//!
//! **Baking** happens at three moments, all off the per-LED path and all under the player
//! mutex (so a frame never sees a half-baked region; at worst one frame starts late, by
//! 17.8 ms for 2048 LEDs x 6 per-LED queries on the C6: led-groups.md §3.11):
//! a deck load (`fx_load`: the module comes from the store, `lm_gm_fetch`), a module upload
//! (`submit_module`: every loaded deck with the module's import hash relinks from the frame,
//! the effect keeps running, D-708), and a slice that no longer holds the region.
//!
//! **Store.** Modules are kept by import hash (main.cpp: `/lfs/gm/%08x.fxm`; the host builds:
//! RAM), at most [`GM_KEEP`], the least recently bound evicted first ([`GmLru`]; the table
//! lives here so the policy is unit-tested once). New groups (or a new map, which drops them)
//! delete every module: they were built for the old groups. Decks keep rendering the lanes
//! they baked, reported STALE, until a module for the new groups arrives.

use super::*;
use ledmapper_fx_vm::link::{self as fxlink, LinkReport, LinkState, Module};

/// Group modules kept on a device (LRU by last bind).
pub const GM_KEEP: usize = 12;

/// Member error codes a mesh `MeshResult` carries for a relayed submit_module
/// (docs/design/led-groups.md §5.2; mirrored in web/src/net/meshEffect.ts).
pub const CODE_STALE_MODULE: u32 = 0xb020;
pub const CODE_BAD_MODULE: u32 = 0xb021;
pub const CODE_MODULE_TOO_LARGE: u32 = 0xb022;

/// The module store's recency table: which import hashes are stored, in bind order.
/// Order is a counter, not a clock: only "least recently bound" matters.
#[derive(Clone, Copy)]
pub struct GmLru {
    /// (import hash, last bind tick); hash 0 = an empty entry.
    e: [(u32, u32); GM_KEEP],
    tick: u32,
}

impl GmLru {
    pub const fn new() -> GmLru {
        GmLru { e: [(0, 0); GM_KEEP], tick: 0 }
    }

    /// Forget everything (the modules were deleted).
    pub fn clear(&mut self) {
        *self = GmLru::new();
    }

    fn next(&mut self) -> u32 {
        self.tick = self.tick.wrapping_add(1);
        self.tick
    }

    /// The entry holding `hash`.
    pub fn find(&self, hash: u32) -> Option<usize> {
        (hash != 0).then(|| self.e.iter().position(|&(h, _)| h == hash)).flatten()
    }

    /// Boot: a module found in the store (bound order unknown: oldest first).
    /// Returns the hash to delete when the store already holds [`GM_KEEP`].
    pub fn seed(&mut self, hash: u32) -> Option<u32> {
        if hash == 0 || self.find(hash).is_some() {
            return None;
        }
        self.store(hash).1
    }

    /// `hash` was bound (a deck linked it): most recent now.
    pub fn touch(&mut self, hash: u32) {
        if let Some(i) = self.find(hash) {
            self.e[i].1 = self.next();
        }
    }

    /// `hash` was stored (replacing its old copy, if any). Returns its entry and the hash
    /// evicted to make room (the least recently bound), if one was.
    pub fn store(&mut self, hash: u32) -> (usize, Option<u32>) {
        let t = self.next();
        if let Some(i) = self.find(hash) {
            self.e[i].1 = t;
            return (i, None);
        }
        if let Some(i) = self.e.iter().position(|&(h, _)| h == 0) {
            self.e[i] = (hash, t);
            return (i, None);
        }
        // Full: the oldest tick goes (ticks wrap: compare by age from now).
        let mut old = 0;
        for i in 1..GM_KEEP {
            if t.wrapping_sub(self.e[i].1) > t.wrapping_sub(self.e[old].1) {
                old = i;
            }
        }
        let gone = self.e[old].0;
        self.e[old] = (hash, t);
        (old, Some(gone))
    }

    /// Stored hashes (diagnostics, tests).
    pub fn len(&self) -> usize {
        self.e.iter().filter(|&&(h, _)| h != 0).count()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

impl Default for GmLru {
    fn default() -> Self {
        GmLru::new()
    }
}

static mut GM_LRU: GmLru = GmLru::new();

/// Per-deck link bookkeeping (`DeckState.link`).
#[derive(Clone, Copy)]
pub(crate) struct DeckLink {
    /// The bound region: `FX_ARENA[off..off + len]` (len 0 = none bound).
    pub off: usize,
    pub len: usize,
    /// The core's import hash (0 = it has no imports).
    pub import_hash: u32,
    /// FNV-1a 32 of the bound module (0 = none bound).
    pub module_hash: u32,
    /// What the last bake did.
    pub report: LinkReport,
    /// Bound for groups that were replaced since (submit_groups, a new map): the lanes keep
    /// rendering until a module for the new groups arrives.
    pub stale: bool,
}

impl DeckLink {
    pub const EMPTY: DeckLink = DeckLink {
        off: 0,
        len: 0,
        import_hash: 0,
        module_hash: 0,
        report: LinkReport { state: 0, consts: 0, lanes: 0, live: 0, empty: 0, bytes: 0, module_resident: false },
        stale: false,
    };

    /// The deck's FxLinkState.
    pub fn state(&self) -> u8 {
        if self.stale && self.module_hash != 0 {
            LinkState::Stale as u8
        } else {
            self.report.state
        }
    }
}

/// The last bake's cost, for the serial log and the HITL (`lm_gm_bake_stats`).
#[derive(Clone, Copy, Default)]
pub struct BakeStats {
    pub last_us: u32,
    pub max_us: u32,
    pub leds: u32,
    pub lanes: u32,
    pub live: u32,
    pub bytes: u32,
    pub count: u32,
}
static mut BAKE: BakeStats = BakeStats { last_us: 0, max_us: 0, leds: 0, lanes: 0, live: 0, bytes: 0, count: 0 };

/// A submit_module the loop task persists (main.cpp, after the reply): the module's
/// import hash, its bytes' place in the request frame, and the module evicted for it.
static mut PERSIST: Option<(u32, u32, u32, u32)> = None;
/// The mesh code of the last submit_module handled (0 = accepted).
static mut LAST_CODE: u32 = 0;

#[cfg(not(feature = "host_store"))]
extern "C" {
    /// main.cpp: read the stored module for `import_hash` (`/lfs/gm/%08x.fxm`) into `out`.
    /// Returns its length, 0 when there is none, < 0 on an error or when `cap` is too small.
    fn lm_gm_fetch(import_hash: u32, out: *mut u8, cap: usize) -> i32;
    fn esp_timer_get_time() -> i64;
}

#[cfg(not(feature = "host_store"))]
fn now_us() -> i64 {
    unsafe { esp_timer_get_time() }
}

#[cfg(feature = "host_store")]
fn now_us() -> i64 {
    0
}

// The host builds' module "store": RAM, one slot per LRU entry.
#[cfg(feature = "host_store")]
const HOST_GM_CAP: usize = if FX_MAX_BYTES < 16384 { FX_MAX_BYTES } else { 16384 };
#[cfg(feature = "host_store")]
static mut HOST_GM: [[u8; HOST_GM_CAP]; GM_KEEP] = [[0; HOST_GM_CAP]; GM_KEEP];
#[cfg(feature = "host_store")]
static mut HOST_GM_LEN: [usize; GM_KEEP] = [0; GM_KEEP];

#[cfg(feature = "host_store")]
unsafe fn lm_gm_fetch(import_hash: u32, out: *mut u8, cap: usize) -> i32 {
    let Some(i) = (*addr_of!(GM_LRU)).find(import_hash) else { return 0 };
    let n = HOST_GM_LEN[i];
    if n == 0 {
        return 0;
    }
    if n > cap {
        return -2;
    }
    core::ptr::copy_nonoverlapping((*addr_of!(HOST_GM))[i].as_ptr(), out, n);
    n as i32
}

/// The groups hash modules must match (0 = no groups stored).
unsafe fn current_groups_hash() -> u32 {
    lm_groups_hash()
}

/// LEDs the lanes cover: the stored map's (group ids are map LED ids), else the strip.
pub(crate) unsafe fn link_leds() -> usize {
    let map = (*addr_of!(MAP_META)).as_ref().map_or(0, |(_, c)| *c as usize);
    let n = if map > 0 {
        map
    } else {
        (*addr_of!(PLAYER)).as_ref().map_or(0, |p| {
            (0..ledmapper_player::HW_CHANNELS).map(|c| p.led_count(c).unwrap_or(0) as usize).sum()
        })
    };
    n.min(FX_TOPO_CAP)
}

/// Where a bake takes the module from.
#[derive(Clone, Copy)]
pub(crate) enum Src<'a> {
    /// The store (`lm_gm_fetch`), by the core's import hash.
    Fetch,
    /// These bytes (a submit_module frame's `fxm`).
    Bytes(&'a [u8]),
}

/// Bake deck `p`'s link region after its buffers (`need` bytes into its slice) and bind
/// it. The caller binds the memo cache after it (`bind_arena`).
pub(crate) unsafe fn bake(p: *mut DeckState, need: usize, src: Src<'_>) {
    let (o, n) = ((*p).arena_off, (*p).arena_len);
    let bytes = core::slice::from_raw_parts((*p).bytes.as_ptr(), (*p).len);
    let Some(vm) = (*p).vm.as_mut() else { return };
    let prog = match Program::parse(bytes) {
        Ok(pr) if pr.n_imports() > 0 => pr,
        _ => {
            vm.clear_link();
            (*p).link = DeckLink::EMPTY;
            return;
        }
    };
    let ih = prog.import_hash();
    let gh = current_groups_hash();
    let leds = link_leds();
    let base = o + need.min(n);
    let avail = n.saturating_sub(need);
    let arena = &mut *addr_of_mut!(FX_ARENA);
    let slice = &mut arena[base..base + avail];
    let t0 = now_us();
    let (r, mh) = match src {
        Src::Bytes(b) => {
            let m = Module::parse(b).ok();
            let r = fxlink::link(&prog, m.as_ref(), leds, gh, slice);
            (r, b)
        }
        Src::Fetch => {
            // Read the module into the slice, then move it to its end: the region is baked
            // in front of it (they must not overlap) and keeps its own copy only when a
            // slot runs live.
            let got = lm_gm_fetch(ih, slice.as_mut_ptr(), slice.len());
            if got > 0 && (got as usize) <= slice.len() {
                let ml = got as usize;
                let at = slice.len() - ml;
                slice.copy_within(0..ml, at);
                let (region, mb) = slice.split_at_mut(at);
                let m = Module::parse(mb).ok();
                let r = fxlink::link(&prog, m.as_ref(), leds, gh, region);
                (r, &*mb)
            } else {
                (fxlink::link(&prog, None, leds, gh, slice), &[][..])
            }
        }
    };
    let dt = (now_us() - t0).clamp(0, u32::MAX as i64) as u32;
    let bound = r.state == LinkState::Ok as u8 || r.state == LinkState::Partial as u8;
    let mh = if bound && !mh.is_empty() { fxlink::fnv1a32(mh) } else { 0 };
    if bound {
        (*addr_of_mut!(GM_LRU)).touch(ih);
    }
    if r.bytes > 0 {
        vm.set_link(&arena[base..base + r.bytes]);
    } else {
        vm.clear_link();
    }
    (*p).link = DeckLink {
        off: base,
        len: r.bytes,
        import_hash: ih,
        module_hash: mh,
        report: r,
        stale: false,
    };
    let b = &mut *addr_of_mut!(BAKE);
    b.last_us = dt;
    b.max_us = b.max_us.max(dt);
    b.leds = leds as u32;
    b.lanes = r.lanes as u32;
    b.live = r.live as u32;
    b.bytes = r.bytes as u32;
    b.count = b.count.wrapping_add(1);
}

/// Keep deck `p`'s bound region where `need` (its buffers) now ends: moved when the
/// buffers moved it, baked again (from the store) when the slice no longer holds it.
pub(crate) unsafe fn keep(p: *mut DeckState, need: usize) {
    let l = (*p).link;
    if l.len == 0 {
        return;
    }
    let (o, n) = ((*p).arena_off, (*p).arena_len);
    let want = o + need;
    if need + l.len > n {
        let stale = l.stale;
        bake(p, need, Src::Fetch);
        // Still for the old groups if they were (the store was emptied).
        (*p).link.stale |= stale && (*p).link.module_hash != 0;
        return;
    }
    if l.off != want {
        let arena = &mut *addr_of_mut!(FX_ARENA);
        arena.copy_within(l.off..l.off + l.len, want);
        (*p).link.off = want;
        if let Some(vm) = (*p).vm.as_mut() {
            vm.set_link(&arena[want..want + l.len]);
        }
    }
}

/// The groups changed (new groups, a clear, or a new map dropped them): every stored
/// module goes (main.cpp deletes the files), and the decks keep their lanes, STALE.
/// Out of line: four callers (code size).
#[inline(never)]
pub(crate) unsafe fn groups_changed() {
    // A boot replay of the groups changes nothing stored: the modules on flash were
    // built for exactly these groups (main.cpp seeds the table after this replay).
    if !REPLAYING {
        (*addr_of_mut!(GM_LRU)).clear();
        #[cfg(feature = "host_store")]
        {
            *addr_of_mut!(HOST_GM_LEN) = [0; GM_KEEP];
        }
    }
    for d in 0..N_DECKS {
        if let Some(p) = deck(d) {
            if (*p).loaded() && (*p).link.module_hash != 0 {
                (*p).link.stale = true;
            }
        }
    }
}

/// lm_player_init: the firmware forgets the store's table (main.cpp seeds it again from
/// `/lfs/gm` after the boot replay of the groups). The host builds' RAM store stands in for
/// the flash, so it survives (a test's "reboot" relinks from it).
pub(crate) unsafe fn reset() {
    #[cfg(not(feature = "host_store"))]
    (*addr_of_mut!(GM_LRU)).clear();
    PERSIST = None;
    LAST_CODE = 0;
}

fn module_error(code: u32, msg: &str) -> pb::ServerMessage {
    unsafe {
        LAST_CODE = code;
    }
    let c = match code {
        CODE_STALE_MODULE => "stale_module",
        CODE_MODULE_TOO_LARGE => "module_too_large",
        _ => "bad_module",
    };
    dump_error(c, msg)
}

/// What a submit_module frame carries: the `.fxm` bytes, or the mesh code it is refused
/// with. Checks the frame alone (not the groups): the gateway's mesh share uses it too.
fn check_frame(frame: &[u8]) -> Result<&[u8], u32> {
    let Some(CArm::SubmitModule(m)) = client_arm(frame) else { return Err(CODE_BAD_MODULE) };
    let fxm = m.fxm();
    if fxm.len() > FX_MAX_BYTES {
        return Err(CODE_MODULE_TOO_LARGE);
    }
    match Module::parse(fxm) {
        Ok(_) => Ok(fxm),
        Err(_) => Err(CODE_BAD_MODULE),
    }
}

/// submit_module (feature "fx_link"): check the module, refuse one built for other groups
/// (`stale_module`, D-707), relink every loaded deck whose core it was generated for (the
/// effect keeps running: the bake happens between two frames, D-708), and keep it (host:
/// RAM; firmware: main.cpp writes `/lfs/gm/%08x.fxm` after the reply). Reply
/// result_ready{map_id: "fxm:%08x"}, or error bad_module / module_too_large / stale_module.
pub(crate) unsafe fn handle_submit_module(frame: &[u8]) -> pb::ServerMessage {
    PERSIST = None;
    LAST_CODE = 0;
    let fxm = match check_frame(frame) {
        Ok(b) => b,
        Err(CODE_MODULE_TOO_LARGE) => {
            return module_error(CODE_MODULE_TOO_LARGE, "group module over this lamp's effect size")
        }
        Err(_) => return module_error(CODE_BAD_MODULE, "not a valid group module"),
    };
    let Ok(m) = Module::parse(fxm) else { return module_error(CODE_BAD_MODULE, "not a valid group module") };
    let gh = m.groups_hash();
    if gh != 0 && gh != current_groups_hash() {
        return module_error(
            CODE_STALE_MODULE,
            "group module built for other groups: resend them",
        );
    }
    let ih = m.import_hash();
    for d in 0..N_DECKS {
        let Some(p) = deck(d) else { continue };
        if !(*p).loaded() {
            continue;
        }
        // The deck's core import hash, as its load recorded it (0: no imports).
        if ih != 0 && (*p).link.import_hash == ih {
            bind_arena_src(p, Some(Src::Bytes(fxm)));
        }
    }
    // A kiosk visitor's module (a locked connection, D-832: visitors use the lamp's groups
    // read-only): it relinked the decks above and goes no further. Nothing is persisted or
    // evicted and the store's table is untouched, so a visit never pushes out the owner's
    // modules or leaves anything on the lamp (D-717).
    if crate::kiosk_ffi::lm_kiosk_msg_locked() {
        return module_ok(ih);
    }
    let (slot, evicted) = (*addr_of_mut!(GM_LRU)).store(ih);
    // Bound already (a deck took it above): that was its last bind.
    let _ = slot;
    #[cfg(feature = "host_store")]
    {
        if fxm.len() <= HOST_GM_CAP {
            (*addr_of_mut!(HOST_GM))[slot][..fxm.len()].copy_from_slice(fxm);
            HOST_GM_LEN[slot] = fxm.len();
        } else {
            HOST_GM_LEN[slot] = 0;
        }
    }
    let off = fxm.as_ptr() as usize - frame.as_ptr() as usize;
    PERSIST = Some((ih, off as u32, fxm.len() as u32, evicted.unwrap_or(0)));
    module_ok(ih)
}

/// submit_module's result_ready{map_id: "fxm:%08x"}.
fn module_ok(ih: u32) -> pb::ServerMessage {
    let mut r = pb::ResultReady::default();
    // "fxm:%08x", without core::fmt (code size).
    let mut id = *b"fxm:00000000";
    for (k, c) in id[4..].iter_mut().enumerate() {
        *c = b"0123456789abcdef"[((ih >> (28 - 4 * k)) & 0xf) as usize];
    }
    // SAFETY: ASCII.
    let _ = r.r#map_id.push_str(unsafe { core::str::from_utf8_unchecked(&id) });
    pb::ServerMessage { r#msg: Some(pb::ServerMessage_::Msg::ResultReady(r)) }
}

/// main.cpp, after a submit_module answered result_ready: what to write
/// (`/lfs/gm/<hash>.fxm` from `req[off..off + len]`) and the module to delete (0 = none).
/// False when there is nothing to persist.
///
/// # Safety
/// Loop task only, after `lm_player_handle`; the pointers are valid.
#[no_mangle]
pub unsafe extern "C" fn lm_gm_persist(hash: *mut u32, off: *mut u32, len: *mut u32, evict: *mut u32) -> bool {
    match (*addr_of_mut!(PERSIST)).take() {
        Some((h, o, l, e)) => {
            *hash = h;
            *off = o;
            *len = l;
            *evict = e;
            true
        }
        None => false,
    }
}

/// main.cpp at boot: a module found in `/lfs/gm`. Returns a hash to delete when the
/// store holds more than [`GM_KEEP`] (0 = none).
///
/// # Safety
/// Before the render task starts (or under the player mutex).
#[no_mangle]
pub unsafe extern "C" fn lm_gm_seed(hash: u32) -> u32 {
    (*addr_of_mut!(GM_LRU)).seed(hash).unwrap_or(0)
}

/// The mesh code (`MeshMemberResult.code`) of the last submit_module handled: 0 accepted,
/// else 0xb020 stale / 0xb021 bad / 0xb022 too large.
///
/// # Safety
/// Loop task only.
#[no_mangle]
pub unsafe extern "C" fn lm_gm_last_code() -> u32 {
    LAST_CODE
}

/// Check a submit_module frame alone (no groups, nothing applied): 0, or the code it would
/// be refused with (0xb021 bad / 0xb022 too large). The gateway's mesh share.
///
/// # Safety
/// `frame` valid for `len` bytes.
#[no_mangle]
pub unsafe extern "C" fn lm_gm_check(frame: *const u8, len: usize) -> u32 {
    if frame.is_null() {
        return CODE_BAD_MODULE;
    }
    match check_frame(core::slice::from_raw_parts(frame, len)) {
        Ok(_) => 0,
        Err(c) => c,
    }
}

/// The import hash of the effect a submit_effect frame carries (0: none, or not one), so
/// main.cpp can read its module ahead of the player mutex.
///
/// # Safety
/// `frame` valid for `len` bytes.
#[no_mangle]
pub unsafe extern "C" fn lm_gm_effect_import_hash(frame: *const u8, len: usize) -> u32 {
    if frame.is_null() {
        return 0;
    }
    let Some(CArm::SubmitEffect(m)) = client_arm(core::slice::from_raw_parts(frame, len)) else { return 0 };
    if !pbview::has_field(m.as_bytes(), pv::SubmitEffectView::FIELD_FXB) {
        return 0;
    }
    Program::parse(m.fxb()).map_or(0, |p| p.import_hash())
}

/// Whether `frame` is a submit_effect whose handling reads nothing from the flash: no store
/// write (`store: true`), no power transition (`power_slot`). main.cpp's transport gate lets it
/// through while the fs writer writes (#2405, fs_gate.h).
///
/// # Safety
/// `frame` valid for `len` bytes, or null.
#[no_mangle]
pub unsafe extern "C" fn lm_submit_effect_plain(frame: *const u8, len: usize) -> bool {
    if frame.is_null() {
        return false;
    }
    matches!(client_arm(core::slice::from_raw_parts(frame, len)),
             Some(CArm::SubmitEffect(m)) if !m.store() && m.power_slot() == 0)
}

/// The last bake: its time (us), the longest since boot, LEDs, lanes, live slots, region
/// bytes and the bake count (the serial log after an upload, the HITL bake-time check).
///
/// # Safety
/// Pointers valid (7 u32s).
#[no_mangle]
pub unsafe extern "C" fn lm_gm_bake_stats(out: *mut u32) {
    let b = *addr_of!(BAKE);
    let v = [b.last_us, b.max_us, b.leds, b.lanes, b.live, b.bytes, b.count];
    core::ptr::copy_nonoverlapping(v.as_ptr(), out, v.len());
}

/// Deck `d`'s link: (state, import hash, module hash, region bytes) — tests, diagnostics.
///
/// # Safety
/// Single firmware thread.
#[no_mangle]
pub unsafe extern "C" fn lm_gm_deck_link(d: u32, out: *mut u32) -> bool {
    let Some(p) = deck(deck_index(d)).filter(|&p| (*p).loaded()) else { return false };
    let l = (*p).link;
    let v = [l.state() as u32, l.import_hash, l.module_hash, l.len as u32, l.report.lanes as u32, l.report.live as u32];
    core::ptr::copy_nonoverlapping(v.as_ptr(), out, v.len());
    true
}

/// Modules the store holds (tests).
///
/// # Safety
/// Single firmware thread.
#[no_mangle]
pub unsafe extern "C" fn lm_gm_stored_count() -> u32 {
    (*addr_of!(GM_LRU)).len() as u32
}
