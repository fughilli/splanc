//! Loop mode on the player (docs/design/loop-mode.md): a named playlist of stored
//! effects the lamp cues and crossfades through by itself, positioned by time.
//!
//! - **Where loops live.** One file per loop, `loop.<slot>` (a `Loop` message body,
//!   <= 4 KiB), written by main.cpp (temp + fsync + rename) only on an edit. RAM keeps
//!   a small index (id, entries, cycle, name) and the running loop's timings
//!   ([`ledmapper_schedule::loops::LoopInfo`]); an entry is read from flash when its
//!   boundary is staged.
//! - **The run** ([`Run`], //firmware/schedule loops.rs): the position is a pure
//!   function of the time since the anchor (UTC on the wall clock, which is mesh time
//!   on a mesh), so a reboot or a late mesh member lands on the entry it would have
//!   been on. With no valid clock the run goes on uptime and re-anchors at a boundary
//!   once a clock comes.
//! - **A boundary** ([`lm_loop_tick`]): 2 s ahead, main.cpp reads the loop file and the
//!   entry's stored-effect record on the loop task (mutex released, below render); the
//!   effect loads onto the deck that is NOT showing (rendering at weight 0), its
//!   keypoint and inline uniforms apply there, and an internal frame glides the
//!   crossfade from the boundary frame (on a mesh: the show grid's frame). Nothing
//!   blanks, and nothing is written per entry: only the run record (16 B) on a start /
//!   stop.
//! - **Pauses.** A manual effect change pauses the loop; 15 min after the last one it
//!   fades back to the entry in force (D-713). A kiosk visitor's change pauses it until
//!   the kiosk reverts. A live show (the schedule's D-567 hold) passes boundaries; the
//!   next one after it steps normally. loop_control{pause} holds until resume.
//!
//! Everything but [`on_applied`] (render, from sched_ffi's K_LOOP frame) runs on the
//! loop task under the player mutex.

use core::ptr::{addr_of, addr_of_mut};

use ledmapper_schedule::loops::{self as lp, Pos, Run, MAX_LOOPS, MAX_LOOP_NAME};
use ledmapper_schedule::Writer;

use super::{
    apply_due, client_arm, clock_ffi, deck, effect_store, handle_blend_keypoints, handle_set_uniforms, kiosk_ffi,
    encode_reply, fx_error, player, power_ffi, pv, scene_ffi, sched_ffi, submit_effect_view, write_arm, CArm, PbOut, DECK_A_IDX, DECK_B_IDX,
};

/// ServerMessage.loop_state.
const SRV_LOOP_STATE: u32 = 75;

/// LoopResult.
const RES_OK: u8 = 0;
const RES_FULL: u8 = 1;
const RES_BAD: u8 = 2;
const RES_NOT_FOUND: u8 = 4;
/// LoopPause.
pub const PAUSE_NONE: u8 = 0;
pub const PAUSE_MANUAL: u8 = 1;
pub const PAUSE_VISITOR: u8 = 2;
pub const PAUSE_LIVE: u8 = 3;
pub const PAUSE_HELD: u8 = 4;
/// LoopSource.
pub const SOURCE_SCHEDULE: u8 = 1;
pub const SOURCE_CONTROL: u8 = 2;
/// LoopEvent.
const EV_ENTRY: u8 = 1;
const EV_STARTED: u8 = 2;
const EV_STOPPED: u8 = 3;
const EV_PAUSED: u8 = 4;
const EV_RESUMED: u8 = 5;
/// LoopAction.
const A_PLAY: i32 = 1;
const A_STOP: i32 = 2;
const A_SKIP: i32 = 3;
const A_PAUSE: i32 = 4;
const A_RESUME: i32 = 5;

/// A manual change pauses the loop this long after the last one (D-713), µs.
pub const MANUAL_RESUME_US: i64 = 15 * 60 * 1_000_000;
/// Boundaries are staged this far ahead, µs (a load + keypoint read fits easily).
const HORIZON_US: i64 = 2_000_000;
/// A step stays with the run this far ahead of its instant, µs (the clock went back).
const KEEP_US: i64 = 2 * HORIZON_US;
/// The planner is polled this often, ms.
const POLL_MS: i64 = 250;
/// loop_state pushes at most this often, ms.
const PUSH_MS: i64 = 1_000;
/// The file slot of the set_loop paging temp (main.cpp: `loop.tmp`).
pub const SLOT_TMP: i32 = MAX_LOOPS as i32;
/// The run record (`loop_run.pb`): "LR", version 1, loop id, source, 3 pad, the UTC
/// anchor ms (i64 LE; 0 = started with no clock and none since).
pub const RECORD_LEN: usize = 16;

/// lm_loop_tick bits.
pub const TICK_NEED_FILE: u32 = 1;
pub const TICK_LOG: u32 = 2;
pub const TICK_RECORD: u32 = 4;
pub const TICK_PUSH: u32 = 8;

#[derive(Clone, Copy)]
struct Indexed {
    id: u8,
    n: u8,
    /// Entries whose effect is not in the store (as of the last read of the file).
    missing: u8,
    name_len: u8,
    cycle_s: u32,
    name: [u8; MAX_LOOP_NAME],
}

/// The stored loops, by file slot.
static mut INDEX: [Option<Indexed>; MAX_LOOPS] = [None; MAX_LOOPS];

struct RunState {
    run: Run,
    slot: u8,
    source: u8,
    /// The run's time line is raw esp_timer µs (no wall clock), not UTC µs.
    uptime: bool,
    /// The UTC anchor, ms (the record's); 0 = unknown yet.
    wall_anchor_ms: i64,
}
static mut RUN: Option<RunState> = None;
/// A start waiting for its loop's file: (loop id, UTC anchor ms (0 = now), source,
/// from the boot record).
static mut PENDING: Option<(u8, i64, u8, bool)> = None;
static mut PAUSE: u8 = PAUSE_NONE;
/// Raw µs of the last manual change (PAUSE_MANUAL).
static mut PAUSE_US: i64 = 0;
/// A resume / skip given a frame (device ms, apply_at_ms) and fade: the catch-up uses them.
static mut RESUME_AT_MS: Option<i64> = None;
static mut RESUME_FADE_MS: Option<u32> = None;
/// UTC µs minus raw µs at the last valid clock reading (a run carries on across a loss).
static mut UTC_MINUS_MONO: Option<i64> = None;
static mut LAST_POLL_MS: i64 = i64::MIN;

/// The step being staged (main.cpp reads its records).
#[derive(Clone, Copy)]
struct Stage {
    entry: u8,
    due_ms: i64,
    fade_ms: u32,
    deck: u8,
    catch_up: bool,
    /// The step before it, and whether `due_ms` is on the mesh's show grid ([`Queued`]).
    prev: Option<Pos>,
    grid: bool,
}
static mut STAGE: Option<Stage> = None;

/// The boundary waiting for its frame (the run's last step, staged and queued): it moves
/// with the clock until it is applied ([`follow_clock`]).
#[derive(Clone, Copy)]
struct Queued {
    /// The step it follows (None: the run's first).
    prev: Option<Pos>,
    /// On the mesh's show grid.
    grid: bool,
}
static mut QUEUED: Option<Queued> = None;
/// The showing entry's effect id (loop_state.now.effect_id).
static mut SHOWING_ID: [u8; lp::MAX_EFFECT_ID] = [0; lp::MAX_EFFECT_ID];
static mut SHOWING_ID_LEN: u8 = 0;
/// A loop glide running: (loop id, entry, device ms it started).
static mut XF: Option<(u8, u8, i64)> = None;
/// Render: the glide applied since the loop task last looked: (loop id, entry, frame
/// ms, due ms).
static mut APPLIED: Option<(u8, u8, i64, i64)> = None;
static mut RECORD_CHANGED: bool = false;
static mut FIRED: u32 = 0;
static mut SKIPPED: u32 = 0;
static mut LAST_SKIP: u8 = 0;
static mut EVENT: u8 = 0;
static mut LAST_PUSH_MS: i64 = i64::MIN;
/// Sources (kiosk_ffi SRC_*) that asked about loops: they get the pushes.
static mut SUBS: u8 = 0;
/// set_loop pages: (loop id, entries assembled so far).
static mut PAGING: Option<(u8, u8)> = None;
/// Scratch for the frames the loop builds (set_uniforms, a header): static, off
/// loopTask's tight stack.
static mut SCRATCH: [u8; 256] = [0; 256];

/// `[loop]` log lines waiting: (what, a, b, c).
const NOTE_N: usize = 6;
static mut NOTES: [Option<(u8, i64, i64, i64)>; NOTE_N] = [None; NOTE_N];
const N_PLAY: u8 = 1;
const N_STAGE: u8 = 2;
const N_SKIP: u8 = 3;
const N_PAUSE: u8 = 4;
const N_RESUME: u8 = 5;
const N_STOP: u8 = 6;
const N_XF_DONE: u8 = 7;
const N_ANCHOR: u8 = 8;
const N_APPLIED: u8 = 9;
const N_MOVE: u8 = 10;
const N_WITHDRAW: u8 = 11;

unsafe fn note(what: u8, a: i64, b: i64, c: i64) {
    if let Some(s) = (*addr_of_mut!(NOTES)).iter_mut().find(|n| n.is_none()) {
        *s = Some((what, a, b, c));
    }
}

unsafe fn run() -> Option<&'static mut RunState> {
    (*addr_of_mut!(RUN)).as_mut()
}

unsafe fn running_id() -> u8 {
    run().map_or(0, |r| r.run.info.id)
}

unsafe fn slot_of(id: u8) -> Option<usize> {
    (*addr_of!(INDEX)).iter().position(|x| x.is_some_and(|x| x.id == id))
}

unsafe fn index_body(slot: usize, body: &[u8]) {
    let (Ok(info), Ok(h)) = (lp::decode(body), lp::header(body)) else {
        INDEX[slot] = None;
        return;
    };
    let nl = h.name.len().min(MAX_LOOP_NAME);
    let mut x = Indexed {
        id: info.id,
        n: info.n,
        missing: 0,
        name_len: nl as u8,
        cycle_s: (info.cycle_us() / 1_000_000) as u32,
        name: [0; MAX_LOOP_NAME],
    };
    x.name[..nl].copy_from_slice(&h.name[..nl]);
    INDEX[slot] = Some(x);
}

/// Now on the run's time line: (µs on it, raw µs).
unsafe fn now_on(rs: &RunState) -> (i64, i64) {
    let mono = clock_ffi::raw_mono_us();
    if rs.uptime {
        return (mono, mono);
    }
    match clock_ffi::wall_now() {
        Some((u, m)) => (u + (mono - m), mono),
        None => (mono + UTC_MINUS_MONO.unwrap_or(0), mono),
    }
}

/// The hidden deck (the one the crossfade is away from).
unsafe fn hidden_deck() -> usize {
    if player().crossfade() >= 0.5 {
        DECK_A_IDX
    } else {
        DECK_B_IDX
    }
}

unsafe fn file_of<'a>(p: *const u8, len: usize) -> &'a [u8] {
    if p.is_null() {
        &[]
    } else {
        core::slice::from_raw_parts(p, len)
    }
}

// -- boot -------------------------------------------------------------------------

/// Boot: index the loop in file `slot` (`body` null = no file).
///
/// # Safety
/// `body` readable for `len` (or null). Loop task (setup).
#[no_mangle]
pub unsafe extern "C" fn lm_loop_boot_slot(slot: u32, body: *const u8, len: usize) {
    let s = slot as usize;
    if s < MAX_LOOPS {
        INDEX[s] = None;
        index_body(s, file_of(body, len));
    }
}

/// Boot: the run record (null = none). A valid one resumes its run at its anchor (the
/// first poll reads the loop's file): the lamp lands on the entry the run is on now.
///
/// # Safety
/// `rec` readable for `len` (or null). Loop task (setup).
#[no_mangle]
pub unsafe extern "C" fn lm_loop_boot_run(rec: *const u8, len: usize) -> bool {
    let r = file_of(rec, len);
    if r.len() != RECORD_LEN || &r[..3] != b"LR\x01" || r[3] == 0 {
        return false;
    }
    let anchor = i64::from_le_bytes([r[8], r[9], r[10], r[11], r[12], r[13], r[14], r[15]]);
    PENDING = Some((r[3], anchor, r[4], true));
    true
}

/// The run record to persist ([`TICK_RECORD`]): its length, 0 = remove the file.
///
/// # Safety
/// `out` writable for [`RECORD_LEN`] bytes. Loop task, under the player mutex.
#[no_mangle]
pub unsafe extern "C" fn lm_loop_run_record(out: *mut u8) -> usize {
    RECORD_CHANGED = false;
    let Some(rs) = run() else { return 0 };
    let o = core::slice::from_raw_parts_mut(out, RECORD_LEN);
    o.fill(0);
    o[..3].copy_from_slice(b"LR\x01");
    o[3] = rs.run.info.id;
    o[4] = rs.source;
    o[8..].copy_from_slice(&rs.wall_anchor_ms.to_le_bytes());
    RECORD_LEN
}

// -- the run ------------------------------------------------------------------------

/// Start loop `id` anchored at `anchor_ms` (UTC; 0 = now); its file is read on the next
/// poll. A schedule start re-handed out with the same anchor (a reconcile) is a no-op.
pub(crate) unsafe fn request_play(id: u8, anchor_ms: i64, source: u8) {
    if let Some(rs) = run() {
        if rs.run.info.id == id && anchor_ms != 0 && rs.wall_anchor_ms == anchor_ms {
            return;
        }
    }
    PENDING = Some((id, anchor_ms, source, false));
}

/// End the run (the lamp stays on what shows).
pub(crate) unsafe fn stop() {
    PENDING = None;
    if run().is_none() {
        return;
    }
    RUN = None;
    STAGE = None;
    QUEUED = None;
    PAUSE = PAUSE_NONE;
    RESUME_AT_MS = None;
    RECORD_CHANGED = true;
    note(N_STOP, 0, 0, 0);
    EVENT = EV_STOPPED;
}

unsafe fn set_pause(p: u8) {
    if run().is_some() && PAUSE != p {
        PAUSE = p;
        STAGE = None;
        QUEUED = None;
        note(N_PAUSE, p as i64, 0, 0);
        EVENT = EV_PAUSED;
    }
}

/// Fade back to the entry in force, from device ms `at_ms` (or now).
unsafe fn resume(at_ms: Option<i64>, fade_ms: Option<u32>) {
    let Some(rs) = run() else { return };
    PAUSE = PAUSE_NONE;
    rs.run.rejoin();
    STAGE = None;
    QUEUED = None;
    sched_ffi::drop_loop_steps();
    LAST_POLL_MS = i64::MIN; // plan on the next pass
    RESUME_AT_MS = at_ms;
    RESUME_FADE_MS = fade_ms;
    note(N_RESUME, 0, 0, 0);
    EVENT = EV_RESUMED;
}

/// A frame the player core is about to handle (lm_player_handle / a stored-effect load;
/// never a replay or the loop's own staging): an owner / agent change of what shows
/// pauses the loop (D-713, restarting its 15 min); a kiosk visitor's pauses it until the
/// kiosk reverts. Out of line: lm_player_handle's frame is on loopTask's deepest path
/// (stack_bound_test), and the arm view must not widen it.
#[inline(never)]
pub(crate) unsafe fn note_frame(frame: &[u8]) {
    if run().is_none() || super::REPLAYING {
        return;
    }
    if shows(frame) {
        if kiosk_ffi::msg_locked() {
            set_pause(PAUSE_VISITOR);
        } else if PAUSE != PAUSE_HELD && PAUSE != PAUSE_VISITOR {
            PAUSE_US = clock_ffi::raw_mono_us();
            set_pause(PAUSE_MANUAL);
        }
    }
}

/// A mesh share (a group change) switched in on its frame (ffi.rs apply_staged): a manual
/// change, as the same change on this lamp alone, so it pauses the run (D-713's 15 min
/// resume applies) at the switch, not on arrival (a share the user chose over pauses
/// nothing). Render task, under the player mutex.
pub(crate) unsafe fn share_applied() {
    if run().is_none() || super::REPLAYING {
        return;
    }
    if PAUSE != PAUSE_HELD && PAUSE != PAUSE_VISITOR {
        PAUSE_US = clock_ffi::raw_mono_us();
        set_pause(PAUSE_MANUAL);
    }
}

/// Whether `frame` changes what the lamp shows (a manual change, [`note_frame`]).
pub(crate) fn shows(frame: &[u8]) -> bool {
    match client_arm(frame) {
        Some(CArm::SetEffect(m)) => !m.effect_id().is_empty(),
        Some(CArm::SubmitEffect(m)) => m.activate() && m.power_slot() == 0,
        Some(CArm::SetCrossfade(_)) => true,
        Some(CArm::LoadStoredEffect(m)) => m.activate(),
        _ => false,
    }
}

/// A mesh catch-up's frame (mesh_blob.rs, a member back on the mesh): true while a run
/// decides what shows and `frame` would change it, so the catch-up leaves it out. The
/// member's own run is the group's (resumed from its record, on the same clock); the
/// group's look applied over it would replace the entry and pause the run as a manual
/// change, out of step with every other member.
///
/// # Safety
/// `frame` valid for `len` bytes (or null). Loop task (the mesh tick); reads the run only.
#[no_mangle]
pub unsafe extern "C" fn lm_loop_owns(frame: *const u8, len: usize) -> bool {
    !frame.is_null() && run().is_some() && shows(core::slice::from_raw_parts(frame, len))
}

/// The kiosk's idle revert: a loop run takes the lamp back (faded to the entry in
/// force) instead of the attract show. False with no run.
///
/// # Safety
/// Loop task, under the player mutex.
#[no_mangle]
pub unsafe extern "C" fn lm_loop_kiosk_revert() -> bool {
    if run().is_none() {
        return (*addr_of!(PENDING)).is_some();
    }
    resume(None, None);
    true
}

/// The kiosk's return to the show (kiosk_ffi.rs): fade back to the entry in force from
/// device ms `at_ms` (the frame a mesh group shares). False with no run.
///
/// # Safety
/// Loop task, under the player mutex.
pub(crate) unsafe fn kiosk_resume(at_ms: i64) -> bool {
    if run().is_none() {
        return (*addr_of!(PENDING)).is_some();
    }
    resume(Some(at_ms), None);
    true
}

/// A loop runs (or is about to): the kiosk's idle revert returns to it.
#[no_mangle]
pub extern "C" fn lm_loop_active() -> bool {
    // SAFETY: reads of two statics on the loop task.
    unsafe { (*addr_of!(RUN)).is_some() || (*addr_of!(PENDING)).is_some() }
}

/// The loop file main.cpp reads for [`TICK_NEED_FILE`]: the pending start's loop, else
/// the running one; -1 = none.
///
/// # Safety
/// Loop task, under the player mutex.
#[no_mangle]
pub unsafe extern "C" fn lm_loop_file_slot() -> i32 {
    let id = match *addr_of!(PENDING) {
        Some((id, ..)) => id,
        None => running_id(),
    };
    slot_of(id).map_or(-1, |s| s as i32)
}

/// Start the pending run with its loop's `file` ([`lm_loop_file_slot`]), then plan.
///
/// # Safety
/// `file` readable for `len` (or null). Loop task, under the player mutex.
#[no_mangle]
pub unsafe extern "C" fn lm_loop_start(file: *const u8, len: usize, now_ms: i64) {
    let Some((id, anchor_ms, source, from_record)) = (*addr_of_mut!(PENDING)).take() else {
        return;
    };
    let (slot, info) = match (slot_of(id), lp::decode(file_of(file, len))) {
        (Some(slot), Ok(info)) if info.id == id => (slot, info),
        _ => {
            // The loop is gone (deleted, or its file damaged): no run.
            RUN = None;
            RECORD_CHANGED = true;
            return;
        }
    };
    let mono = clock_ffi::raw_mono_us();
    let utc_now = clock_ffi::wall_now().map(|(u, m)| u + (mono - m));
    let (uptime, anchor_us, wall_ms) = match (anchor_ms, utc_now) {
        (0, Some(u)) => (false, u, u.div_euclid(1000)),
        (0, None) => (true, mono, 0),
        (a, Some(_)) => (false, a.saturating_mul(1000), a),
        // A record and no clock yet (a power cut on a site without internet): from the
        // start of the loop on uptime, re-anchored once a clock comes.
        (a, None) => (true, mono, a),
    };
    RUN = Some(RunState { run: Run::new(info, anchor_us), slot: slot as u8, source, uptime, wall_anchor_ms: wall_ms });
    STAGE = None;
    QUEUED = None;
    sched_ffi::drop_loop_steps();
    PAUSE = PAUSE_NONE;
    if !from_record {
        RECORD_CHANGED = true;
    }
    note(N_PLAY, id as i64, wall_ms, uptime as i64);
    EVENT = EV_STARTED;
    plan(now_ms);
}

unsafe fn skip(entry: u8, why: u8) {
    SKIPPED = SKIPPED.wrapping_add(1);
    LAST_SKIP = why;
    note(N_SKIP, entry as i64, why as i64, 0);
}

/// The clock moved under the run: onto UTC once one comes, onto uptime if it is lost.
unsafe fn track_clock(rs: &mut RunState) {
    let mono = clock_ffi::raw_mono_us();
    let wall = clock_ffi::wall_now().map(|(u, m)| u + (mono - m));
    match (rs.uptime, wall) {
        (true, Some(utc)) => {
            // Without a visible change: the entry showing stays until the UTC time line's
            // next boundary. A run started with no clock gets its anchor now (written once).
            if rs.wall_anchor_ms == 0 {
                rs.wall_anchor_ms = (rs.run.anchor_us + (utc - mono)).div_euclid(1000);
                RECORD_CHANGED = true;
            }
            withdraw(rs, mono);
            rs.run.reanchor(rs.wall_anchor_ms.saturating_mul(1000), utc);
            rs.uptime = false;
            note(N_ANCHOR, rs.wall_anchor_ms, 0, 0);
        }
        (false, None) => {
            if let Some(off) = UTC_MINUS_MONO {
                rs.run.shift(off);
                rs.uptime = true;
            }
        }
        _ => {}
    }
    if let Some(utc) = wall {
        UTC_MINUS_MONO = Some(utc - mono);
    }
}

/// Take the queued boundary out again: the entry showing stays, and the run goes on from
/// it, or from the entry in force at `now_us` when that is another one.
unsafe fn withdraw(rs: &mut RunState, now_us: i64) {
    let (Some(q), Some(step)) = ((*addr_of_mut!(QUEUED)).take(), rs.run.last) else { return };
    let id = rs.run.info.id;
    let Some(due) = sched_ffi::loop_step_due(id, step.entry) else { return };
    sched_ffi::move_loop_step(id, step.entry, due, None);
    let shows = if hidden_deck() == DECK_A_IDX { DECK_B_IDX } else { DECK_A_IDX };
    if let Some(d) = deck(shows) {
        set_showing((*d).effect_id().as_bytes());
    }
    let cur = lp::position(&rs.run.info, rs.run.anchor_us, now_us);
    rs.run.last = q.prev.filter(|p| cur.is_some_and(|c| p.same_step(&c)));
    LAST_POLL_MS = i64::MIN; // plan on this pass
    note(N_WITHDRAW, step.entry as i64, 0, 0);
}

/// Keep the queued boundary on its instant when the clock is corrected (network time after
/// a restart, a time set by hand, the mesh's): it was turned into device time once, up to
/// 2 s ahead. Within a frame and a half it stays, so members of a mesh, whose correction is
/// the same, all move it or all keep it. One the correction puts out of reach (its entry
/// over already, or again more than [`KEEP_US`] ahead) is taken out and planned anew.
unsafe fn follow_clock(now_ms: i64) {
    let Some(q) = (*addr_of_mut!(QUEUED)).as_mut() else { return };
    let Some(rs) = run().filter(|r| !r.uptime) else { return };
    let Some(step) = rs.run.last else { return };
    let Some(due) = sched_ffi::loop_step_due(rs.run.info.id, step.entry) else {
        QUEUED = None; // applied
        return;
    };
    let (now_us, _) = now_on(rs);
    let lead_us = step.start_us - now_us;
    let period_us = 1_000_000 / i64::from((*addr_of!(super::FPS)).rung_fps().max(1));
    let mesh = clock_ffi::mesh_due_ms(step.start_us, now_ms, period_us);
    let want = mesh.map_or(now_ms + lead_us.div_euclid(1000), |(d, _)| d);
    // Onto the grid of a mesh that came after the staging: to the very frame.
    let joined = !q.grid && mesh.is_some_and(|(_, k)| k.is_some());
    q.grid |= joined;
    let keep_us = if joined { 0 } else { period_us * 3 / 2 };
    if (want - due).abs() * 1000 <= keep_us || want.max(due) <= now_ms {
        return;
    }
    if now_us >= step.end_us || (lead_us > KEEP_US && q.prev.is_some()) {
        withdraw(rs, now_us);
        return;
    }
    sched_ffi::move_loop_step(rs.run.info.id, step.entry, due, Some(want.max(now_ms)));
    note(N_MOVE, step.entry as i64, want - due, want - now_ms);
}

/// Plan the next step (a boundary within the horizon, or the catch-up): stage it.
unsafe fn plan(now_ms: i64) -> u32 {
    if (*addr_of!(STAGE)).is_some() {
        return TICK_NEED_FILE;
    }
    let Some(rs) = run() else { return 0 };
    track_clock(rs);
    let (now_us, mono) = now_on(rs);
    if PAUSE == PAUSE_MANUAL && mono - PAUSE_US >= MANUAL_RESUME_US {
        resume(None, None);
    }
    let Some(rs) = run() else { return 0 };
    if PAUSE != PAUSE_NONE || sched_ffi::live_now() {
        // Boundaries pass (a live show counts them skipped); the next after it steps.
        if rs.run.pass(now_us) > 0 && PAUSE == PAUSE_NONE {
            skip(rs.run.showing().map_or(0, |p| p.entry), sched_ffi::SKIP_LIVE);
        }
        return TICK_LOG;
    }
    let target = hidden_deck();
    // A power transition plays on deck B: the step waits for it (a late boundary then
    // lands as a catch-up).
    if target == DECK_B_IDX && power_ffi::owns_deck_b() {
        return 0;
    }
    let prev = rs.run.last;
    // The clock went back past the entry showing: back to the one in force, else the run
    // would wait for its time to come again.
    if (*addr_of!(QUEUED)).is_none() && prev.is_some_and(|p| {
        p.start_us - now_us > KEEP_US
            && !lp::position(&rs.run.info, rs.run.anchor_us, now_us).is_some_and(|c| p.same_step(&c))
    }) {
        rs.run.rejoin();
    }
    let Some(step) = rs.run.plan(now_us, HORIZON_US) else { return 0 };
    let lead_ms = (step.at_us - now_us).max(0) / 1000;
    let mut due = now_ms + lead_ms;
    let mut grid = false;
    if !rs.uptime && !step.catch_up {
        // On a mesh: through the mesh's wall-clock record onto the show grid (the same
        // frame on every member).
        let period_us = 1_000_000 / i64::from((*addr_of!(super::FPS)).rung_fps().max(1));
        if let Some((d, k)) = clock_ffi::mesh_due_ms(step.at_us, now_ms, period_us) {
            due = d.max(now_ms);
            grid = k.is_some();
        }
    }
    let mut fade = step.fade_ms;
    if step.catch_up {
        if let Some(at) = (*addr_of_mut!(RESUME_AT_MS)).take() {
            due = at.max(now_ms);
        }
        if let Some(f) = (*addr_of_mut!(RESUME_FADE_MS)).take() {
            fade = f;
        }
    }
    STAGE = Some(Stage { entry: step.pos.entry, due_ms: due, fade_ms: fade, deck: target as u8, catch_up: step.catch_up, prev, grid });
    note(N_STAGE, step.pos.entry as i64, due - now_ms, target as i64);
    TICK_NEED_FILE | TICK_LOG
}

/// The loop task, every pass (cheap between the 4 Hz polls). Returns TICK_*.
///
/// # Safety
/// Loop task, under the player mutex.
#[no_mangle]
pub unsafe extern "C" fn lm_loop_tick(now_ms: i64, wss_open: bool, ble_connected: bool) -> u32 {
    let mut bits = 0;
    follow_clock(now_ms);
    if !wss_open {
        SUBS &= !(1 << kiosk_ffi::SRC_WSS);
    }
    if !ble_connected {
        SUBS &= !(1 << kiosk_ffi::SRC_BLE);
    }
    if let Some((id, e, at, due)) = (*addr_of_mut!(APPLIED)).take() {
        let unix_ms = clock_ffi::wall_now().map_or(0, |(u, _)| u.div_euclid(1000) - (now_ms - at));
        note(N_APPLIED, i64::from(id) | i64::from(e) << 8, at - due, unix_ms);
        FIRED = FIRED.wrapping_add(1);
        XF = Some((id, e, at));
        EVENT = EV_ENTRY;
    }
    if let Some((id, e, at)) = *addr_of!(XF) {
        if !sched_ffi::xf_ramping() {
            XF = None;
            // The glide's length is to the frame it ended on (render's), not to this pass:
            // `lag` is how long the loop task took to notice (a busy pass).
            let seen = now_ms - at;
            let ms = sched_ffi::xf_ended_ms()
                .map(|end| i64::from(end.wrapping_sub(at as u32) as i32))
                .filter(|ms| (0..=seen).contains(ms))
                .unwrap_or(seen);
            note(N_XF_DONE, i64::from(id) | i64::from(e) << 8, ms, seen - ms);
        }
    }
    if (*addr_of!(PENDING)).is_some() || (*addr_of!(STAGE)).is_some() {
        bits |= TICK_NEED_FILE;
    }
    if LAST_POLL_MS == i64::MIN || !(0..POLL_MS).contains(&(now_ms - LAST_POLL_MS)) {
        LAST_POLL_MS = now_ms;
        bits |= plan(now_ms);
    }
    if RECORD_CHANGED {
        bits |= TICK_RECORD;
    }
    if EVENT != 0 && SUBS != 0 && (LAST_PUSH_MS == i64::MIN || now_ms - LAST_PUSH_MS >= PUSH_MS) {
        bits |= TICK_PUSH;
    }
    if (*addr_of!(NOTES)).iter().any(|n| n.is_some()) {
        bits |= TICK_LOG;
    }
    bits
}

/// Resolve the staged step against its loop's `file`: the entry's stored effect id into
/// `id_out` (the length) for main.cpp to read its record and call [`lm_loop_load`];
/// 0 = nothing to load (its effect is missing: the entry showing stays; or a catch-up
/// onto what already shows).
///
/// # Safety
/// The pointers valid for their lengths. Loop task, under the player mutex.
#[no_mangle]
pub unsafe extern "C" fn lm_loop_resolve(file: *const u8, len: usize, id_out: *mut u8, id_cap: usize) -> i32 {
    let Some(st) = *addr_of!(STAGE) else { return 0 };
    let Some(e) = lp::entry(file_of(file, len), st.entry as usize) else {
        STAGE = None;
        skip(st.entry, sched_ffi::SKIP_NO_EFFECT);
        return 0;
    };
    // An entry that cues a scene shows this member's own entry of it.
    let own = (!e.scene_id.is_empty()).then(|| scene_ffi::peek(e.scene_id)).flatten();
    let id = match &own {
        Some(o) => o.effect(),
        None if !e.scene_id.is_empty() => &[][..],
        None => e.effect_id,
    };
    if id.is_empty() || id.len() > id_cap || effect_store::find(id).is_none() {
        STAGE = None;
        skip(st.entry, sched_ffi::SKIP_NO_EFFECT);
        return 0;
    }
    // A catch-up (a boot, a resume) onto the effect already showing, with nothing of its
    // own to apply: it simply goes on.
    let showing = if st.deck as usize == DECK_A_IDX { DECK_B_IDX } else { DECK_A_IDX };
    let plain = e.keypoint.is_empty() && e.uniforms().next().is_none();
    if st.catch_up && plain && deck(showing).is_some_and(|d| (*d).renders() && (*d).effect_id().as_bytes() == id) {
        STAGE = None;
        set_showing(id);
        return 0;
    }
    core::slice::from_raw_parts_mut(id_out, id.len()).copy_from_slice(id);
    id.len() as i32
}

unsafe fn set_showing(id: &[u8]) {
    let n = id.len().min(lp::MAX_EFFECT_ID);
    SHOWING_ID[..n].copy_from_slice(&id[..n]);
    SHOWING_ID_LEN = n as u8;
}

/// Load the staged entry's stored-effect record `rec` onto the hidden deck, active (it
/// renders under a 0 crossfade weight). Never persisted: no flash write per entry. The
/// entry's keypoint recall, if any, is written to `kp_out` as a blend_keypoints frame
/// (its length: main.cpp reads that keypoint's files, then calls [`lm_loop_finish`]).
/// Returns -1 when the record is unusable (skipped), else the keypoint frame's length.
///
/// # Safety
/// The pointers valid for their lengths (or `rec` null). Loop task, under the mutex.
#[no_mangle]
pub unsafe extern "C" fn lm_loop_load(
    rec: *const u8,
    len: usize,
    file: *const u8,
    flen: usize,
    kp_out: *mut u8,
    kp_cap: usize,
) -> i32 {
    let Some(st) = *addr_of!(STAGE) else { return -1 };
    let rec = file_of(rec, len);
    let loaded = effect_store::parse_header(rec).and_then(|h| match client_arm(rec.get(h.frame_off..)?) {
        Some(CArm::SubmitEffect(s)) => Some(s),
        _ => None,
    });
    // The load is onto the hidden deck: nothing that shows changes before the boundary, so
    // the autoscaler keeps its rung (a load restarts its search at DEFAULT_FPS, which is off
    // the mesh's frame grid: the entry's last seconds ran at ~30 fps and the boundary
    // applied on plain time, a frame apart between members). It still sees the deck's cost.
    let gen = super::FPS_GEN;
    let ok = loaded.is_some_and(|s| {
        matches!(
            submit_effect_view(&s, st.deck as usize, true).r#msg,
            Some(ledmapper_pb::ledmapper_::v1_::ServerMessage_::Msg::ResultReady(_))
        )
    });
    super::FPS_GEN = gen;
    if !ok {
        STAGE = None;
        skip(st.entry, sched_ffi::SKIP_NO_EFFECT);
        return -1;
    }
    let Some(e) = lp::entry(file_of(file, flen), st.entry as usize) else { return 0 };
    if e.keypoint.is_empty() || kp_out.is_null() {
        return 0;
    }
    // ClientMessage{blend_keypoints{deck, weights: [{name, 1.0}]}}: a recall.
    let out = core::slice::from_raw_parts_mut(kp_out, kp_cap);
    let mut w = Writer::new(out);
    w.message(44, |w| {
        w.uint(1, u64::from(st.deck));
        w.message(2, |w| {
            w.bytes(1, e.keypoint);
            w.float(2, 1.0);
        });
    });
    if w.full {
        0
    } else {
        w.written() as i32
    }
}

/// Finish the staged entry: recall its keypoint (`kp` from [`lm_loop_load`], its files
/// read ahead), apply its inline uniforms (live only), then queue the glide (and the
/// entry's brightness) for the boundary frame.
///
/// # Safety
/// The pointers valid for their lengths (or null). Loop task, under the player mutex.
#[no_mangle]
pub unsafe extern "C" fn lm_loop_finish(file: *const u8, flen: usize, kp: *const u8, kp_len: usize) {
    let Some(st) = (*addr_of_mut!(STAGE)).take() else { return };
    let Some(rs) = run() else { return };
    let (id, curve, mode) = (rs.run.info.id, rs.run.info.curve, rs.run.info.color_mode);
    let mut level = -1.0f32;
    if kp_len > 0 {
        let _ = handle_blend_keypoints(file_of(kp, kp_len));
    }
    if let Some(e) = lp::entry(file_of(file, flen), st.entry as usize) {
        if e.uniforms().next().is_some() {
            // ClientMessage{set_uniforms{values, commit: false, deck}}.
            let n = {
                let mut w = Writer::new(&mut *addr_of_mut!(SCRATCH));
                w.message(23, |w| {
                    for u in e.uniforms() {
                        w.bytes(1, u);
                    }
                    w.uint(2, 0);
                    w.uint(3, u64::from(st.deck));
                });
                if w.full {
                    0
                } else {
                    w.written()
                }
            };
            if n > 0 {
                let _ = handle_set_uniforms(&(*addr_of!(SCRATCH))[..n]);
            }
        }
        if e.brightness > 0.0 {
            level = e.brightness;
        }
        match (!e.scene_id.is_empty()).then(|| scene_ffi::peek(e.scene_id)).flatten() {
            Some(o) => {
                if o.level > 0.0 && level < 0.0 {
                    level = o.level;
                }
                set_showing(o.effect());
            }
            None => set_showing(e.effect_id),
        }
    }
    sched_ffi::queue_loop_step(id, st.entry, st.due_ms, st.deck as usize == DECK_B_IDX, st.fade_ms, curve, mode, level);
    QUEUED = (!st.catch_up).then_some(Queued { prev: st.prev, grid: st.grid });
}

/// Render: a loop glide started on this frame (sched_ffi's K_LOOP frame).
pub(crate) unsafe fn on_applied(id: u8, entry: u8, at_ms: i64, due_ms: i64) {
    APPLIED = Some((id, entry, at_ms, due_ms));
}

// -- the arms -----------------------------------------------------------------------

/// The loop file main.cpp reads for this loop message: a slot, [`SLOT_TMP`] for the
/// set_loop paging temp, -1 = none.
///
/// # Safety
/// `frame` readable for `len`. Loop task, under the player mutex.
#[no_mangle]
pub unsafe extern "C" fn lm_loop_file_for(frame: *const u8, len: usize) -> i32 {
    let slot = |id: u32| u8::try_from(id).ok().and_then(|i| slot_of(i)).map_or(-1, |s| s as i32);
    match client_arm(file_of(frame, len)) {
        Some(CArm::SetLoop(m)) if m.entry_offset() > 0 => SLOT_TMP,
        Some(CArm::GetLoops(m)) if m.loop_id() != 0 => slot(m.loop_id()),
        Some(CArm::GetLoops(_)) => lm_loop_file_slot(),
        Some(CArm::LoopControl(m)) if m.action() == A_PLAY => slot(m.loop_id()),
        _ => -1,
    }
}

/// The answer to a loop message there was no heap for: nothing changed.
///
/// # Safety
/// `out` valid for `cap`. Loop task, under the player mutex.
#[no_mangle]
pub unsafe extern "C" fn lm_loop_no_memory(out: *mut u8, cap: usize) -> i32 {
    encode_reply(&fx_error("no_memory", "not enough memory for the loop; nothing changed"), out, cap)
}

/// set_loop / delete_loop / get_loops / loop_control, with the loop `file` main.cpp read
/// ([`lm_loop_file_for`]). The reply (loop_state) goes to `out` (its length returned); a
/// file to write to `new_file` (`*new_len`, usize::MAX = none) for slot `*write_slot`
/// ([`SLOT_TMP`] = the paging temp); `*remove_mask` (bit n = `loop.<n>`, bit
/// [`MAX_LOOPS`] = the temp) lists files to remove.
///
/// # Safety
/// The pointers valid for their lengths. Loop task, under the player mutex.
#[no_mangle]
pub unsafe extern "C" fn lm_loop_handle(
    frame: *const u8,
    len: usize,
    file: *const u8,
    flen: usize,
    new_file: *mut u8,
    new_cap: usize,
    new_len: *mut usize,
    write_slot: *mut i32,
    remove_mask: *mut u32,
    now_ms: i64,
    out: *mut u8,
    cap: usize,
) -> i32 {
    *new_len = usize::MAX;
    *write_slot = -1;
    *remove_mask = 0;
    let file = file_of(file, flen);
    let nf = core::slice::from_raw_parts_mut(new_file, new_cap);
    SUBS |= 1 << kiosk_ffi::current_src();
    // A kiosk visitor's "Back to the show" (loop_control{resume}): the kiosk returns too.
    kiosk_ffi::note_frame(file_of(frame, len), now_ms);
    let mut shown = file;
    let mut offset = 0;
    let result = match client_arm(file_of(frame, len)) {
        Some(CArm::SetLoop(m)) => {
            let (r, w) = apply_set(&m, file, nf, &mut *remove_mask);
            if let Some((slot, n)) = w {
                *new_len = n;
                *write_slot = slot;
                if slot != SLOT_TMP {
                    shown = &nf[..n];
                }
            }
            r
        }
        Some(CArm::DeleteLoop(m)) => {
            PAGING = None;
            apply_delete(m.id(), m.all(), &mut *remove_mask)
        }
        Some(CArm::GetLoops(m)) => {
            offset = m.entry_offset() as usize;
            RES_OK
        }
        Some(CArm::LoopControl(m)) => control(&m, file, now_ms),
        _ => RES_BAD,
    };
    write_arm(out, cap, SRV_LOOP_STATE, |w| write_state(w, shown, offset, result, 0))
}

/// set_loop: a whole loop (offset 0, no `more`) goes to its slot; pages are assembled in
/// the temp file, in order, and the last one moves to the slot.
unsafe fn apply_set(
    m: &pv::SetLoopView<'_>,
    file: &[u8],
    nf: &mut [u8],
    remove_mask: &mut u32,
) -> (u8, Option<(i32, usize)>) {
    if m.replace_all() {
        PAGING = None;
        *remove_mask |= (1 << (MAX_LOOPS + 1)) - 1;
        INDEX = [None; MAX_LOOPS];
        stop();
    }
    let Some(l) = m.r#loop() else { return (RES_OK, None) };
    let page = l.as_bytes();
    let Some(id) = lp::header(page).ok().and_then(|h| u8::try_from(h.id).ok()).filter(|&i| i > 0) else {
        return (RES_BAD, None);
    };
    let cap = nf.len().min(lp::BODY_CAP);
    let off = m.entry_offset() as usize;
    let n = if off == 0 {
        if page.len() > cap {
            return (RES_BAD, None);
        }
        nf[..page.len()].copy_from_slice(page);
        page.len()
    } else {
        // A later page: the same loop, the next entries, appended to the temp.
        let in_order = matches!(*addr_of!(PAGING), Some((p, got)) if p == id && got as usize == off);
        if !in_order || file.len() > cap {
            PAGING = None;
            *remove_mask |= 1 << MAX_LOOPS;
            return (RES_BAD, None);
        }
        nf[..file.len()].copy_from_slice(file);
        let mut n = file.len();
        for e in lp::entry_bodies(page) {
            let mut w = Writer::new(&mut nf[n..cap]);
            w.bytes(3, e);
            if w.full {
                PAGING = None;
                *remove_mask |= 1 << MAX_LOOPS;
                return (RES_BAD, None);
            }
            n += w.written();
        }
        n
    };
    let body = &nf[..n];
    let entries = lp::entry_bodies(body).count();
    if m.more() {
        if entries >= lp::MAX_ENTRIES {
            PAGING = None;
            return (RES_BAD, None);
        }
        PAGING = Some((id, entries as u8));
        return (RES_OK, Some((SLOT_TMP, n)));
    }
    if off > 0 {
        *remove_mask |= 1 << MAX_LOOPS;
    }
    PAGING = None;
    let Ok(info) = lp::decode(body) else { return (RES_BAD, None) };
    let Some(slot) = slot_of(id).or_else(|| (*addr_of!(INDEX)).iter().position(|x| x.is_none())) else {
        return (RES_FULL, None);
    };
    index_body(slot, body);
    // The running loop was edited: it goes on with the new entries at the same anchor
    // (fading to the entry now in force).
    if let Some(rs) = run() {
        if rs.run.info.id == id {
            rs.run.info = info;
            rs.slot = slot as u8;
            resume(None, None);
        }
    }
    (RES_OK, Some((slot as i32, n)))
}

unsafe fn apply_delete(id: u32, all: bool, remove_mask: &mut u32) -> u8 {
    if all {
        INDEX = [None; MAX_LOOPS];
        *remove_mask |= (1 << MAX_LOOPS) - 1;
        stop();
        return RES_OK;
    }
    let Some(id) = u8::try_from(id).ok() else { return RES_NOT_FOUND };
    let Some(slot) = slot_of(id) else { return RES_NOT_FOUND };
    INDEX[slot] = None;
    *remove_mask |= 1 << slot;
    if running_id() == id {
        stop();
    }
    RES_OK
}

unsafe fn control(m: &pv::LoopControlView<'_>, file: &[u8], now_ms: i64) -> u8 {
    let at = apply_due(m.apply_at_ms(), player().time_base_ms(), now_ms);
    let fade = Some(m.crossfade_ms()).filter(|&f| f > 0);
    match m.action() {
        A_PLAY => {
            let Some(id) = u8::try_from(m.loop_id()).ok().filter(|&i| slot_of(i).is_some()) else {
                return RES_NOT_FOUND;
            };
            PENDING = Some((id, m.anchor_unix_ms().unwrap_or(0).max(0), SOURCE_CONTROL, false));
            RESUME_AT_MS = at;
            RESUME_FADE_MS = fade;
            // Its file is at hand: start now (the reply reports the run).
            lm_loop_start(file.as_ptr(), file.len(), now_ms);
            RES_OK
        }
        A_STOP => {
            stop();
            RES_OK
        }
        _ if run().is_none() => RES_NOT_FOUND,
        A_SKIP => {
            // Shift the anchor so the next entry starts now: the time position follows on.
            if let Some(rs) = run() {
                let (now_us, _) = now_on(rs);
                if let Some(p) = lp::position(&rs.run.info, rs.run.anchor_us, now_us) {
                    rs.run.anchor_us -= (p.end_us - now_us).max(0);
                    if !rs.uptime {
                        rs.wall_anchor_ms = rs.run.anchor_us.div_euclid(1000);
                        RECORD_CHANGED = true;
                    }
                }
            }
            resume(at, fade);
            RES_OK
        }
        A_PAUSE => {
            set_pause(PAUSE_HELD);
            RES_OK
        }
        A_RESUME => {
            resume(at, fade);
            RES_OK
        }
        _ => RES_BAD,
    }
}

/// A nested message at `field`, sized by a counting pass first.
fn nested(w: &mut PbOut, field: u32, body: impl Fn(&mut PbOut)) {
    let mut c = PbOut { buf: None, n: 0, ok: true };
    body(&mut c);
    w.key(field, 2);
    w.varint(c.n as u64);
    body(w);
}

fn nz(w: &mut PbOut, f: u32, v: u64) {
    if v != 0 {
        w.uint(f, v);
    }
}

/// The LoopState body: the list, `file`'s loop from entry `offset` (8 per page), the run.
unsafe fn write_state(w: &mut PbOut, file: &[u8], offset: usize, result: u8, ev: u8) {
    let h = lp::header(file).ok();
    if let Some(h) = h {
        // The summary's missing count, refreshed from the file at hand.
        let n = lp::entry_bodies(file).count();
        let missing = (0..n).filter(|&i| lp::entry(file, i).is_some_and(|e| e.scene_id.is_empty() && effect_store::find(e.effect_id).is_none())).count();
        if let Some(s) = u8::try_from(h.id).ok().and_then(|i| slot_of(i)) {
            if let Some(x) = (*addr_of_mut!(INDEX))[s].as_mut() {
                x.missing = missing.min(255) as u8;
            }
        }
    }
    for x in (*addr_of!(INDEX)).iter().flatten() {
        nested(w, 1, |w| {
            w.uint(1, u64::from(x.id));
            if x.name_len > 0 {
                w.bytes(2, &x.name[..x.name_len as usize]);
            }
            w.uint(3, u64::from(x.n));
            w.uint(4, u64::from(x.cycle_s));
            nz(w, 5, u64::from(x.missing));
        });
    }
    if let Some(h) = h {
        let hdr = {
            let mut hw = Writer::new(&mut *addr_of_mut!(SCRATCH));
            lp::write_header(&mut hw, &h);
            hw.written()
        };
        nested(w, 2, |w| {
            for &b in &(*addr_of!(SCRATCH))[..hdr] {
                w.byte(b);
            }
            for e in lp::entry_bodies(file).skip(offset).take(lp::PAGE_ENTRIES) {
                w.bytes(3, e);
            }
        });
        nz(w, 3, offset as u64);
        let n = lp::entry_bodies(file).count();
        let mut listed = 0;
        for i in 0..n {
            if let Some(e) = lp::entry(file, i).filter(|e| e.scene_id.is_empty() && effect_store::find(e.effect_id).is_none()) {
                if listed < 8 {
                    w.bytes(5, e.effect_id);
                    listed += 1;
                }
            }
        }
    }
    if let Some(rs) = run() {
        nested(w, 4, |w| write_now(w, rs));
    }
    nz(w, 6, u64::from(FIRED));
    nz(w, 7, u64::from(SKIPPED));
    nz(w, 8, u64::from(LAST_SKIP));
    nz(w, 9, u64::from(result));
    nz(w, 10, u64::from(ev));
    nz(w, 11, MAX_LOOPS as u64);
    nz(w, 12, lp::MAX_ENTRIES as u64);
}

/// The run's LoopNow at `field` (kiosk_status.loop), nothing with no run.
pub(crate) unsafe fn write_now_field(w: &mut PbOut, field: u32) {
    if let Some(rs) = run() {
        nested(w, field, |w| write_now(w, rs));
    }
}

/// LoopNow.
unsafe fn write_now(w: &mut PbOut, rs: &RunState) {
    let (now_us, mono) = now_on(rs);
    let pos = lp::position(&rs.run.info, rs.run.anchor_us, now_us);
    nz(w, 1, u64::from(rs.run.info.id));
    nz(w, 2, rs.run.showing().map_or(0, |p| p.entry) as u64);
    nz(w, 3, u64::from(rs.run.info.n));
    if SHOWING_ID_LEN > 0 {
        w.bytes(4, &(*addr_of!(SHOWING_ID))[..SHOWING_ID_LEN as usize]);
    }
    nz(w, 5, (player().crossfade() >= 0.5) as u64);
    nz(w, 6, pos.map_or(0, |p| ((p.end_us - now_us).max(0) / 1000) as u64));
    let paused = if PAUSE == PAUSE_NONE && sched_ffi::live_now() { PAUSE_LIVE } else { PAUSE };
    nz(w, 7, u64::from(paused));
    if PAUSE == PAUSE_MANUAL {
        nz(w, 8, ((MANUAL_RESUME_US - (mono - PAUSE_US)).max(0) / 1_000_000) as u64);
    }
    if rs.wall_anchor_ms > 0 {
        w.uint(9, rs.wall_anchor_ms as u64);
    }
    nz(w, 10, u64::from(rs.source));
    nz(w, 11, rs.uptime as u64);
    nz(w, 12, pos.map_or(0, |p| p.cycle.min(u64::from(u32::MAX))));
}

/// The owed loop_state push ([`TICK_PUSH`]) into `out`; 0 = none.
///
/// # Safety
/// `out` writable for `cap`. Loop task, under the player mutex.
#[no_mangle]
pub unsafe extern "C" fn lm_loop_build_push(now_ms: i64, out: *mut u8, cap: usize) -> i32 {
    let ev = core::mem::take(&mut *addr_of_mut!(EVENT));
    if ev == 0 {
        return 0;
    }
    LAST_PUSH_MS = now_ms;
    write_arm(out, cap, SRV_LOOP_STATE, |w| write_state(w, &[], 0, RES_OK, ev))
}

/// Whether connection `src` (kiosk SRC_*) gets loop_state pushes.
#[no_mangle]
pub extern "C" fn lm_loop_subscribed(src: u32) -> bool {
    // SAFETY: a byte read.
    src < 8 && unsafe { SUBS } & (1 << src) != 0
}

/// One waiting `[loop]` line (NUL-terminated) into `out`; 0 when none.
///
/// # Safety
/// `out` writable for `cap`. Loop task, under the player mutex.
#[no_mangle]
pub unsafe extern "C" fn lm_loop_status_line(out: *mut u8, cap: usize) -> usize {
    use core::fmt::Write;
    if out.is_null() || cap == 0 {
        return 0;
    }
    let Some((what, a, b, c)) = (*addr_of_mut!(NOTES)).iter_mut().find_map(|n| n.take()) else {
        return 0;
    };
    let mut l = sched_ffi::Line { buf: core::slice::from_raw_parts_mut(out, cap), n: 0 };
    let id = running_id();
    let _ = match what {
        N_PLAY => write!(l, "[loop] play id={a} anchor_ms={b} uptime={c}"),
        N_STAGE => write!(l, "[loop] stage id={id} idx={a} in_ms={b} deck={c}"),
        N_SKIP => write!(l, "[loop] skip id={id} idx={a} why={b}"),
        N_PAUSE => write!(l, "[loop] pause id={id} why={a}"),
        N_RESUME => write!(l, "[loop] resume id={id}"),
        N_STOP => write!(l, "[loop] stop"),
        N_XF_DONE => write!(l, "[loop] xf_done id={} idx={} ms={b} lag_ms={c}", a & 0xff, a >> 8),
        N_MOVE => write!(l, "[loop] move id={id} idx={a} by_ms={b} in_ms={c}"),
        N_WITHDRAW => write!(l, "[loop] withdraw id={id} idx={a}"),
        N_ANCHOR => write!(l, "[loop] anchor id={id} anchor_ms={a}"),
        _ => write!(l, "[loop] boundary id={} idx={} late_ms={b} unix_ms={c}", a & 0xff, a >> 8),
    };
    let n = l.n;
    l.buf[n] = 0;
    n
}

/// Test hook: forget everything (a fresh boot).
///
/// # Safety
/// Test thread only.
#[cfg(not(target_os = "none"))]
#[no_mangle]
pub unsafe extern "C" fn lm_loop_test_reset() {
    INDEX = [None; MAX_LOOPS];
    RUN = None;
    PENDING = None;
    PAUSE = PAUSE_NONE;
    RESUME_AT_MS = None;
    RESUME_FADE_MS = None;
    UTC_MINUS_MONO = None;
    LAST_POLL_MS = i64::MIN;
    STAGE = None;
    QUEUED = None;
    XF = None;
    APPLIED = None;
    RECORD_CHANGED = false;
    FIRED = 0;
    SKIPPED = 0;
    LAST_SKIP = 0;
    EVENT = 0;
    LAST_PUSH_MS = i64::MIN;
    SUBS = 0;
    PAGING = None;
    NOTES = [None; NOTE_N];
}

/// Test hook: the manual pause's 15 min ran out.
///
/// # Safety
/// Test thread only.
#[cfg(not(target_os = "none"))]
#[no_mangle]
pub unsafe extern "C" fn lm_loop_test_age_manual() {
    PAUSE_US -= MANUAL_RESUME_US;
}
