//! Scenes on the player (docs/design/mesh-messaging.md §4): the mesh's stored scenes, and
//! a cue that makes this member show its own entry from one instant.
//!
//! - **Where scenes live.** One file, `/lfs/scenes.pb` (//firmware/schedule scenes.rs: up
//!   to 8 Scene bodies and the scene shown last), read and written by main.cpp on the loop
//!   task with the mutex released (temp + fsync + rename), only on a change. RAM keeps this
//!   member's own entry of each stored scene ([`OWN`], for schedule rules and loop entries
//!   that cue one) and the scene cued last ([`CUED`], what a gateway's catch-up sends).
//! - **A cue** (`cue_scene`, relayed to every member): this member's entry is the first
//!   that names it (its node, a lamp set it is in, or every member). Its stored effect goes
//!   onto the deck that is not showing and the crossfade glides to it from the cue's anchor
//!   (sched_ffi.rs's staging: on a mesh, the show grid's frame, the same on every member),
//!   the output brightness ramping with it. The load is the boot effect on either deck, so
//!   the member shows its entry again after a restart.
//! - **A member that joins later** gets a catch-up from the gateway (mesh_blob.rs): the
//!   cued scene and the cue, and lands on its own entry ([`lm_scene_catch_up`]).
//! - **A manual change** of what shows (an effect, a crossfade) ends the scene here: it no
//!   longer shows it, and a gateway stops sending it in catch-ups.
//!
//! Everything runs on the loop task under the player mutex.

use core::ptr::{addr_of, addr_of_mut};

use ledmapper_schedule::scenes::{self, SceneView, StoreError, MAX_ID, MAX_SCENE, MAX_SCENES};
use ledmapper_schedule::rule::{WT_LEN, WT_VARINT};
use ledmapper_schedule::Fields;

use super::{client_arm, clock_ffi, effect_store, power_ffi, sched_ffi, write_arm, CArm, PbOut};

/// ClientMessage arms.
pub const ARM_CUE_SCENE: u32 = 171;
pub const ARM_STORE_SCENE: u32 = 172;
pub const ARM_GET_SCENES: u32 = 173;
/// ServerMessage.scene_state.
const SRV_SCENE_STATE: u32 = 85;

/// SceneResult.
const RES_OK: u8 = 0;
const RES_FULL: u8 = 1;
const RES_BAD: u8 = 2;
const RES_NOT_FOUND: u8 = 3;
const RES_NO_EFFECT: u8 = 4;
const RES_BUSY: u8 = 6;

/// This member: its mesh node (0 = on no mesh) and the lamp sets (mesh groups) it is in.
static mut ME: u16 = 0;
static mut GROUPS: [u8; 8] = [0; 8];
static mut GROUPS_N: u8 = 0;

/// This member's entry of a stored scene: the scene id's FNV-1a, the effect, transition
/// and brightness (<= 0: leave it).
#[derive(Clone, Copy)]
pub(crate) struct Own {
    id_hash: u32,
    effect: [u8; MAX_ID],
    effect_len: u8,
    pub fade_ms: u32,
    pub level: f32,
}

impl Own {
    pub fn effect(&self) -> &[u8] {
        &self.effect[..self.effect_len as usize]
    }
}

/// Own entries of the stored scenes (None: no entry names this member, or no scene).
static mut OWN: [Option<Own>; MAX_SCENES] = [None; MAX_SCENES];

/// What shows: the scene (its id), this member's entry in it (-1: none names it), the
/// effect, the cue's anchor (UTC ms, 0 = at once).
struct Current {
    id: [u8; MAX_ID],
    id_len: u8,
    entry: i8,
    effect: [u8; MAX_ID],
    effect_len: u8,
    anchor_ms: i64,
}
static mut CUR: Current = Current { id: [0; MAX_ID], id_len: 0, entry: -1, effect: [0; MAX_ID], effect_len: 0, anchor_ms: 0 };

/// The scene cued last, whole (a gateway's catch-up sends it); cleared by a manual change.
static mut CUED: [u8; MAX_SCENE] = [0; MAX_SCENE];
static mut CUED_LEN: u8 = 0;

fn fnv1a(b: &[u8]) -> u32 {
    b.iter().fold(0x811c_9dc5u32, |h, &x| (h ^ u32::from(x)).wrapping_mul(0x0100_0193))
}

unsafe fn groups() -> &'static [u8] {
    &(*addr_of!(GROUPS))[..GROUPS_N as usize]
}

unsafe fn file_of<'a>(p: *const u8, n: usize) -> &'a [u8] {
    if p.is_null() || n == 0 {
        &[]
    } else {
        core::slice::from_raw_parts(p, n)
    }
}

/// This member's node and lamp sets (the mesh, on a membership change; host tests). The own
/// entries are recomputed at the next scenes-file pass (a scene message or the boot).
///
/// # Safety
/// `groups` valid for `n` bytes (or null). Loop task.
#[no_mangle]
pub unsafe extern "C" fn lm_scene_set_member(node: u16, groups: *const u8, n: usize) {
    ME = node;
    let g = file_of(groups, n);
    let k = g.len().min(8);
    (*addr_of_mut!(GROUPS))[..k].copy_from_slice(&g[..k]);
    GROUPS_N = k as u8;
}

/// Recompute [`OWN`] from the scenes file.
unsafe fn index(file: &[u8]) {
    let own = &mut *addr_of_mut!(OWN);
    *own = [None; MAX_SCENES];
    for (slot, v) in scenes::bodies(file).filter_map(|b| SceneView::decode(b).ok()).enumerate().take(MAX_SCENES) {
        own[slot] = v.own(ME, groups()).map(|(_, e)| {
            let mut effect = [0u8; MAX_ID];
            effect[..e.effect_id.len()].copy_from_slice(e.effect_id);
            Own { id_hash: fnv1a(v.id), effect, effect_len: e.effect_id.len() as u8, fade_ms: e.transition_ms, level: e.brightness }
        });
    }
}

/// Boot: the scenes file (null: none). The scene shown last becomes the current one (its
/// effect is already the boot effect) and the cued one a gateway would send.
///
/// # Safety
/// `file` valid for `len` bytes (or null). Loop task, under the player mutex.
#[no_mangle]
pub unsafe extern "C" fn lm_scene_boot(file: *const u8, len: usize) {
    let file = file_of(file, len);
    index(file);
    let c = scenes::current(file);
    if let Some(v) = scenes::find(file, c.id) {
        set_current(&v, c.anchor_ms);
    }
}

/// Make `v` the current (and cued) scene, cued at `anchor_ms`.
unsafe fn set_current(v: &SceneView<'_>, anchor_ms: i64) {
    let cur = &mut *addr_of_mut!(CUR);
    cur.id[..v.id.len()].copy_from_slice(v.id);
    cur.id_len = v.id.len() as u8;
    cur.anchor_ms = anchor_ms;
    cur.entry = -1;
    cur.effect_len = 0;
    if let Some((i, e)) = v.own(ME, groups()) {
        cur.entry = i as i8;
        cur.effect[..e.effect_id.len()].copy_from_slice(e.effect_id);
        cur.effect_len = e.effect_id.len() as u8;
    }
    let body = v.body();
    (*addr_of_mut!(CUED))[..body.len()].copy_from_slice(body);
    CUED_LEN = body.len() as u8;
}

/// This member's entry of stored scene `id`, without making it current (a loop entry).
///
/// # Safety
/// Loop task, under the player mutex.
pub(crate) unsafe fn peek(id: &[u8]) -> Option<Own> {
    let h = fnv1a(id);
    (*addr_of!(OWN)).iter().flatten().find(|o| o.id_hash == h).copied()
}

/// This member's entry of stored scene `id` (a schedule rule or loop entry cues it at device
/// ms `due_ms`); it becomes the current scene. None: no such scene, or no entry names it.
///
/// # Safety
/// Loop task, under the player mutex.
pub(crate) unsafe fn own(id: &[u8], _due_ms: i64) -> Option<Own> {
    let o = peek(id)?;
    let cur = &mut *addr_of_mut!(CUR);
    let n = id.len().min(MAX_ID);
    cur.id[..n].copy_from_slice(&id[..n]);
    cur.id_len = n as u8;
    cur.effect = o.effect;
    cur.effect_len = o.effect_len;
    cur.anchor_ms = clock_ffi::wall_now().map_or(0, |(u, _)| u.div_euclid(1000));
    Some(o)
}

/// A frame the player core is about to handle (ffi.rs, beside loop_ffi's): a manual change
/// of what shows ends the scene on this member, and a gateway's catch-ups stop sending it.
/// Out of line: lm_player_handle's frame is on loopTask's deepest path.
#[inline(never)]
pub(crate) unsafe fn note_frame(frame: &[u8]) {
    if CUED_LEN == 0 && (*addr_of!(CUR)).id_len == 0 {
        return;
    }
    if super::loop_ffi::shows(frame) {
        CUED_LEN = 0;
        let cur = &mut *addr_of_mut!(CUR);
        cur.id_len = 0;
        cur.entry = -1;
        cur.effect_len = 0;
    }
}

/// The device ms a cue anchored at `anchor_ms` (UTC ms; 0 = at once) lands on: on a mesh,
/// the show grid's frame (the same on every member); never before now.
unsafe fn due_of(anchor_ms: u64, now_ms: i64) -> i64 {
    if anchor_ms == 0 {
        return now_ms;
    }
    let at_us = (anchor_ms as i64).saturating_mul(1000);
    let period_us = 1_000_000 / i64::from((*addr_of!(super::FPS)).rung_fps().max(1));
    if let Some((d, k)) = clock_ffi::mesh_due_ms(at_us, now_ms, period_us) {
        sched_ffi::note_scene_frame(k.unwrap_or(-1));
        return d.max(now_ms);
    }
    let mono = clock_ffi::raw_mono_us();
    match clock_ffi::wall_now() {
        Some((u, m)) => (now_ms + (at_us - (u + (mono - m))) / 1000).max(now_ms),
        None => now_ms,
    }
}

/// Which scene file `frame` changes or needs: true for every scene arm (main.cpp reads the
/// file for each).
#[no_mangle]
pub unsafe extern "C" fn lm_scene_arm(frame: *const u8, len: usize) -> bool {
    matches!(client_arm(file_of(frame, len)), Some(CArm::CueScene(_) | CArm::StoreScene(_) | CArm::GetScenes(_)))
}

/// cue_scene / store_scene / get_scenes with the scenes file: the reply (scene_state) into
/// `out`; a changed file into `new_file` with `*new_len` (usize::MAX = unchanged). Returns
/// the reply's length.
///
/// # Safety
/// The pointers valid for their lengths (`file` may be null). Loop task, under the player
/// mutex (main.cpp read the file and the effect store's headers before taking it).
#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn lm_scene_handle(
    frame: *const u8,
    len: usize,
    file: *const u8,
    flen: usize,
    new_file: *mut u8,
    new_cap: usize,
    new_len: *mut usize,
    now_ms: i64,
    out: *mut u8,
    cap: usize,
) -> i32 {
    *new_len = usize::MAX;
    let file = file_of(file, flen);
    let nf = core::slice::from_raw_parts_mut(new_file, new_cap);
    index(file);
    let mut shown = file;
    let mut detail: &[u8] = &[];
    let result = match client_arm(file_of(frame, len)) {
        Some(CArm::StoreScene(m)) => {
            let (mut scene, mut del) = (None, None);
            let mut fs = Fields::new(m.as_bytes());
            for f in fs.by_ref() {
                match (f.number, f.wt) {
                    (1, WT_LEN) => scene = Some(f.bytes),
                    (2, WT_LEN) if !f.bytes.is_empty() => del = Some(f.bytes),
                    _ => {}
                }
            }
            let r = match (fs.bad, scene, del) {
                (false, Some(s), None) => scenes::store(file, s, nf),
                (false, None, Some(id)) => scenes::delete(file, id, nf),
                _ => Err(StoreError::Bad(scenes::SceneError::Malformed)),
            };
            match r {
                Ok(n) => {
                    *new_len = n;
                    shown = &nf[..n];
                    index(shown);
                    // The cued scene changed under the cue: the catch-up sends the new one.
                    let c = scenes::current(shown);
                    match scenes::find(shown, c.id) {
                        Some(v) => {
                            let body = v.body();
                            (*addr_of_mut!(CUED))[..body.len()].copy_from_slice(body);
                            CUED_LEN = body.len() as u8;
                        }
                        None => CUED_LEN = 0,
                    }
                    RES_OK
                }
                Err(StoreError::Full) => RES_FULL,
                Err(StoreError::NotFound) => RES_NOT_FOUND,
                Err(_) => RES_BAD,
            }
        }
        Some(CArm::CueScene(m)) => {
            let (mut id, mut anchor, mut fade) = (&[][..], 0u64, 0u32);
            let mut fs = Fields::new(m.as_bytes());
            for f in fs.by_ref() {
                match (f.number, f.wt) {
                    (1, WT_LEN) => id = f.bytes,
                    (2, WT_VARINT) => anchor = f.value,
                    (3, WT_VARINT) => fade = u32::try_from(f.value).unwrap_or(u32::MAX),
                    _ => {}
                }
            }
            if fs.bad || id.is_empty() || id.len() > MAX_ID || fade > scenes::MAX_TRANSITION_MS {
                RES_BAD
            } else {
                match scenes::find(file, id) {
                    None => RES_NOT_FOUND,
                    Some(v) => {
                        let r = cue(&v, anchor, fade, now_ms);
                        if r == RES_OK {
                            if let Ok(n) = scenes::set_current(file, v.id, anchor as i64, nf) {
                                *new_len = n;
                                shown = &nf[..n];
                            }
                        }
                        r
                    }
                }
            }
        }
        Some(CArm::GetScenes(m)) => {
            let mut fs = Fields::new(m.as_bytes());
            if let Some(f) = fs.by_ref().find(|f| f.number == 1 && f.wt == WT_LEN) {
                match scenes::find(file, f.bytes) {
                    Some(v) => {
                        detail = v.body();
                        RES_OK
                    }
                    None => RES_NOT_FOUND,
                }
            } else {
                RES_OK
            }
        }
        _ => RES_BAD,
    };
    write_arm(out, cap, SRV_SCENE_STATE, |w| {
        write_state(w, shown, result);
        if !detail.is_empty() {
            w.bytes(8, detail);
        }
    })
}

/// Show `v`'s own entry from `anchor_ms` (UTC ms, 0 = at once), over `fade` ms (0 = the
/// entry's transition).
unsafe fn cue(v: &SceneView<'_>, anchor_ms: u64, fade: u32, now_ms: i64) -> u8 {
    let Some((_, e)) = v.own(ME, groups()) else {
        // No entry names this member: it keeps what it shows, and knows the scene is on.
        set_current(v, anchor_ms as i64);
        return RES_OK;
    };
    if effect_store::find(e.effect_id).is_none() {
        return RES_NO_EFFECT;
    }
    // A power transition plays on deck B: the cue would have nowhere to load.
    if player_hidden_is_b() && power_ffi::owns_deck_b() {
        return RES_BUSY;
    }
    super::loop_ffi::stop();
    let fade_ms = if fade > 0 { fade } else { e.transition_ms };
    sched_ffi::stage_scene(e.effect_id, due_of(anchor_ms, now_ms), fade_ms, e.brightness);
    set_current(v, anchor_ms as i64);
    RES_OK
}

unsafe fn player_hidden_is_b() -> bool {
    super::player().crossfade() < 0.5
}

/// The SceneState body.
unsafe fn write_state(w: &mut PbOut, file: &[u8], result: u8) {
    for v in scenes::bodies(file).filter_map(|b| SceneView::decode(b).ok()) {
        w.bytes(1, v.id);
    }
    let cur = &*addr_of!(CUR);
    if cur.id_len > 0 {
        w.bytes(2, &cur.id[..cur.id_len as usize]);
        // int32: a negative one is ten bytes, sign-extended.
        w.uint(3, i64::from(cur.entry) as u64);
        if cur.effect_len > 0 {
            w.bytes(4, &cur.effect[..cur.effect_len as usize]);
        }
        if cur.anchor_ms > 0 {
            w.uint(5, cur.anchor_ms as u64);
        }
    }
    let mut listed = 0;
    for v in scenes::bodies(file).filter_map(|b| SceneView::decode(b).ok()) {
        if let Some((_, e)) = v.own(ME, groups()) {
            if listed < 8 && effect_store::find(e.effect_id).is_none() {
                w.bytes(6, e.effect_id);
                listed += 1;
            }
        }
    }
    if result != RES_OK {
        w.uint(7, u64::from(result));
    }
}

/// A gateway's catch-up for a member back on the mesh (mesh_blob.rs): the cued scene and
/// the cue, as a state blob's frames (`len (2, BE) ‖ ClientMessage`, each relayed): the
/// member stores the scene and shows its own entry at once. 0 when no scene is cued (the
/// gateway's own look goes instead), or `out` is too small.
///
/// # Safety
/// `out` writable for `cap` bytes. Loop task (the mesh tick), between messages.
#[no_mangle]
pub unsafe extern "C" fn lm_scene_catch_up(out: *mut u8, cap: usize) -> u32 {
    let n = CUED_LEN as usize;
    if n == 0 {
        return 0;
    }
    let scene = &(*addr_of!(CUED))[..n];
    let Ok(v) = SceneView::decode(scene) else { return 0 };
    let buf = core::slice::from_raw_parts_mut(out, cap);
    let mut o = 0usize;
    // store_scene{scene}
    let store = |w: &mut PbOut| {
        w.key(ARM_STORE_SCENE, 2);
        let mut c = PbOut { buf: None, n: 0, ok: true };
        c.bytes(1, scene);
        w.varint(c.n as u64);
        w.bytes(1, scene);
    };
    // cue_scene{scene_id} (at once: the member is late by however long it was away)
    let cue = |w: &mut PbOut| {
        w.key(ARM_CUE_SCENE, 2);
        w.varint((2 + v.id.len()) as u64);
        w.bytes(1, v.id);
    };
    for f in [&store as &dyn Fn(&mut PbOut), &cue] {
        let mut c = PbOut { buf: None, n: 0, ok: true };
        f(&mut c);
        if o + 2 + c.n > cap {
            return 0;
        }
        buf[o..o + 2].copy_from_slice(&(c.n as u16).to_be_bytes());
        let mut w = PbOut { buf: Some(&mut buf[o + 2..o + 2 + c.n]), n: 0, ok: true };
        f(&mut w);
        if !w.ok {
            return 0;
        }
        o += 2 + c.n;
    }
    o as u32
}

/// The "[scene] ..." status line for a cue just handled (main.cpp logs it), NUL-terminated.
/// Returns its length.
///
/// # Safety
/// `out` writable for `cap` bytes. Loop task, under the player mutex.
#[no_mangle]
pub unsafe extern "C" fn lm_scene_status_line(out: *mut u8, cap: usize) -> usize {
    use core::fmt::Write;
    if out.is_null() || cap == 0 {
        return 0;
    }
    let cur = &*addr_of!(CUR);
    let mut l = sched_ffi::Line { buf: core::slice::from_raw_parts_mut(out, cap), n: 0 };
    let id = core::str::from_utf8(&cur.id[..cur.id_len as usize]).unwrap_or("?");
    let fx = core::str::from_utf8(&cur.effect[..cur.effect_len as usize]).unwrap_or("?");
    let _ = write!(l, "[scene] cue id={id} entry={} effect={fx} anchor_ms={} me={:04x}", cur.entry, cur.anchor_ms, ME);
    let n = l.n;
    l.buf[n] = 0;
    n
}

/// Host tests: forget every scene's RAM state.
///
/// # Safety
/// Single test thread.
#[no_mangle]
pub unsafe extern "C" fn lm_scene_test_reset() {
    *addr_of_mut!(OWN) = [None; MAX_SCENES];
    CUED_LEN = 0;
    let cur = &mut *addr_of_mut!(CUR);
    cur.id_len = 0;
    cur.entry = -1;
    cur.effect_len = 0;
    cur.anchor_ms = 0;
    ME = 0;
    GROUPS_N = 0;
}
