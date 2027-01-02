//! C ABI over the Rust player stack, for the Arduino (C++) player app.
//!
//! One player, one arena, one connection at a time — everything lives in
//! `static`s (the C6 app is single-threaded; Arduino `loop()` is the only
//! caller). The transport hands every received protocol frame to
//! [`lm_player_handle`], which routes exactly like the host tests do:
//! upload arms (submit_map / submit_topology) go through the arena decoder
//! (`ledmapper_store`) so the generated envelope never needs upload-sized
//! capacity; everything else decodes through the firmware-profile bindings
//! (`ledmapper_pb_fw`) into the session core (`ledmapper_player`), with
//! `ignore_repeated_cap_err` so oversized Pi-profile telemetry truncates
//! instead of erroring.
//!
//! The render-side accessors (`lm_pattern_*`, `lm_counting_color`) are what
//! the FastLED frame loop polls; they are pure reads.

#![no_std]

// The OTA core's C ABI (ota_ffi.h) rides in this staticlib for the app's
// update hooks (ota_app.cpp): linked here, not referenced from Rust.
extern crate splanc_ota;
// Likewise the Ethernet + network outputs core (netout_ffi.h) for the P4's
// netout_app.cpp (docs/design/p4-ethernet-ddp.md).
extern crate splanc_netout;

use core::convert::Infallible;
use core::ffi::c_void;
use core::ptr::{addr_of, addr_of_mut};

use core::sync::atomic::{AtomicBool, AtomicU8, Ordering as AtOrd};

use ledmapper_arena::Arena;
use ledmapper_bss::BssOption;
use ledmapper_fps::{FpsController, MAX_FPS};
use ledmapper_fx_jit::{plan_blocks_into_consts, target_words, PlanOut};
use ledmapper_fx_vm::{
    Budget, Counters as FxCounters, Frame as FxFrame, JitBlock, JitFn, Led as FxLed, Outcome,
    Program, Rgb as Rgb8, Vm as FxVm,
};
use ledmapper_keypoint::{self as kp, Morph};
use ledmapper_osc::{self as osc, Config as OscConfig, PortTable};
use ledmapper_pb::ledmapper_::v1_ as pb;
use ledmapper_player::apply_queue::{apply_due, ApplyQueue};
use ledmapper_player::{upload_malformed, upload_too_large, Player};
use ledmapper_view::ledmapper::v1 as pv;
use pv::client_message::Msg as CArm;
use ledmapper_store::{
    decode_submit_map_streamed, decode_submit_topology_streamed, dump, envelope_arm, groups,
    parse_upload_chunk, submit_topology_digest, BlockReader, StoreError, StoredAssociation, StoredTopoGeom, TopoDigest,
    Str64, ARM_GET_STORED_MAP, ARM_SUBMIT_GROUPS, ARM_SUBMIT_MAP, ARM_SUBMIT_MODULE,
    ARM_SUBMIT_TOPOLOGY,
};
use micropb::PbRead;

// Sensor core glue: lm_sensor_* C ABI, the seqlocked snapshot, get_sensors /
// calibrate_sensors (docs/design/sensor-core.md).
mod sensor_ffi;
pub use sensor_ffi::*;
// Named live values (sensor fusion outputs, driver exports) bound to effect
// uniforms by name (docs/design/sensor-core.md).
mod uniform_pool;
// A member's IMU over the mesh (mesh_ffi.rs drives these; host tests too).
pub use uniform_pool::{lm_topic_forget_mesh, lm_topic_imu_sample, lm_topic_local, lm_topic_mb_stats, lm_topic_post, lm_topic_pub, lm_topic_pub_gen, lm_topic_pub_record, lm_topic_pub_restore, lm_topic_reads};
// The member records (DEVICE_LOG_MEMBER; the mesh crate shares the layout): lm_member_row.
pub mod member_record;
// The driver VM host (FUG-107): one `.fxb` I2C driver, exports into the pool.
mod driver_ffi;
pub use driver_ffi::*;
// The Wi-Fi rejoin policy (auto / fixed / manual / offline): config + protocol arms.
mod wifi_ffi;
pub use wifi_ffi::*;
// The FX debugger (docs/design/fx-debugger.md): pause / step / snapshot.
mod fxdbg;
pub use fxdbg::*;
// The P4 shades a frame on both HP cores (docs/design/p4-dual-core.md).
#[cfg(any(lm_cpu_400m, not(target_arch = "riscv32")))]
mod fx_smp;
#[cfg(any(lm_cpu_400m, not(target_arch = "riscv32")))]
pub use fx_smp::{lm_fx_smp, lm_fx_smp_batch, lm_fx_smp_begin, lm_fx_smp_bind, lm_fx_smp_bytes};
// Lamp power (docs/design/lamp-power.md): on/off, ON/OFF transitions, the
// toggle trigger, power_state pushes.
mod power_ffi;
pub use power_ffi::*;
// Kiosk mode (docs/design/kiosk-mode.md): the lock gate, idle revert, owner unlock.
// A public module (not glob re-exported: its pure helpers share names with wifi_ffi's).
pub mod kiosk_ffi;
// The on-device effect store (effect_store.rs, docs/design/effect-store.md).
pub mod effect_store;
// The wall clock (docs/design/wall-clock.md): the software RTC on esp_timer, the
// POSIX TZ zone, set_wall_clock / get_clock, the soft-reset carry-over.
pub mod clock_ffi;
// Network time (docs/design/wall-clock.md, D-561): the //firmware/sntp client the
// netstack drives, set_clock_config, clock_state.ntp.
pub mod sntp_ffi;
// The hardware RTC (docs/design/wall-clock.md "Hardware RTC"): a //firmware/rtc chip
// on the sensor bus as a clock source, written back by the loop task.
pub mod rtc_ffi;
// Wall-clock schedules (sched_ffi.rs, docs/design/schedule.md).
pub mod sched_ffi;
// LED groups: group modules, the module store and linking (gm.rs, docs/design/led-groups.md).
pub mod gm;
pub use gm::*;
// Loop mode (loop_ffi.rs, docs/design/loop-mode.md).
pub mod loop_ffi;
// Scenes: the mesh's stored scenes and their cues (scene_ffi.rs, mesh-messaging.md §4).
pub mod scene_ffi;
// Feature state on the heap while the feature is in use, not in static RAM (ram.rs).
mod ram;
#[cfg(not(target_arch = "riscv32"))]
pub use ram::lm_ram_test_refuse;
// Live moves: replies the transport may drop on a full send window (live_move.rs, C8).
pub mod live_move;
// What a client message is, for the kiosk lock and every reader alike.
pub mod one_arm;
pub use live_move::lm_live_move;

/// The frame's `ClientMessage` arm, read IN PLACE (pbview: no by-value
/// envelope, no capacity profile). None when the frame isn't a valid encoding.
fn client_arm(frame: &[u8]) -> Option<CArm<'_>> {
    pv::ClientMessageView::parse(frame).ok()?.msg()
}

/// The resident topology GEOMETRY: branch points, segments and their polyline
/// vertices. The per-LED map and associations never land here — they stream
/// straight into the per-LED caches below — so this doesn't scale with LED
/// count, only with the scan's shape. Reset wholesale per topology upload.
///
/// The decode is exact-size (two passes: count, then fill three exactly-sized
/// arrays), so a topology of J branch points, S segments and V polyline
/// vertices needs `16·J + 24·S + 12·V` bytes (+ ≤ 8 B alignment;
/// `ledmapper_store::TopoCounts::arena_bytes`). 12 KB fits e.g. J = 27,
/// S = 51, V = 206 (a 462-LED scan, ~4.1 KB) about 3x over. Beyond it, an
/// upload gets the bounded ArenaFull ("map_too_large"), never a crash.
const ARENA_BYTES: usize = 12 * 1024;

static mut ARENA_MEM: [u8; ARENA_BYTES] = [0; ARENA_BYTES];
static mut ARENA: Option<Arena<'static>> = None;
/// The stored map's id + LED count. The per-LED positions live in FX_LED_POS
/// (below), streamed in — the raw StoredMap is never resident.
static mut MAP_META: Option<(Str64, u32)> = None;
/// FNV-1a 32 of the stored map's LED entries (id, xyz bits, in wire order), taken as the
/// positions stream in; with MAP_META it tells a re-upload of the same map (#1453).
static mut MAP_POS_HASH: u32 = 0;
/// The last map upload was the stored map again (same id, LED count and positions): it kept
/// the groups, topology and group modules, so main.cpp keeps their files too.
static mut MAP_SAME: bool = false;
/// The resident topology geometry (branch points + segments); the per-LED
/// associations are folded into FX_LED_TOPO, not kept here. Borrows ARENA.
static mut GEOM: Option<StoredTopoGeom<'static>> = None;
/// [`TopoDigest`] of the live topology (with GEOM): get_stored_map serves topo.pb only
/// when the file's digest is this one.
static mut TOPO_DIGEST: Option<TopoDigest> = None;
/// The stored map's generation: bumped by every change of the map, its topology or its
/// groups (and by a failed upload of one). A get_stored_map pull is tied to the generation
/// its first window (offset 0) saw; a later window of another one ends it with
/// `map_changed`, never a bundle mixed from two maps.
static mut STORE_GEN: u32 = 1;
static mut PULL_GEN: u32 = 0;
/// stored_layout()'s answer for STORE_GEN (it decodes the whole map file once per map).
static mut LAYOUT: Option<(u32, Option<FileLayout>)> = None;
/// Safe start (main.cpp fs_begin_and_restore): the stored map is NOT loaded (no MAP_META), but
/// it is still the lamp's map. get_stored_map then serves the files as they are, checked
/// against each other instead of against the live map.
static mut FILES_ONLY: bool = false;
/// Safe start: the stored map file's (map_id, led_count, position hash), read once at boot
/// (lm_stored_files_only): what a map upload is compared with, as MAP_META otherwise, so saving
/// the same map back keeps its topology and groups (#1453).
static mut FILES_META: Option<(Str64, u32, u32)> = None;
/// The stored LED groups (docs/design/led-groups.md §2.6). Never resident: the
/// submit_groups frame is persisted verbatim (main.cpp kGroupsPath) and the
/// `LedGroups` body is read back out of it on demand (lm_groups_read) for
/// get_stored_map. HAS_GROUPS: groups are stored; GROUPS_HASH: FNV-1a 32 of the
/// body; GROUPS_BODY: the body's (offset, length) inside the frame (= the file).
static mut HAS_GROUPS: bool = false;
static mut GROUPS_HASH: u32 = 0;
static mut GROUPS_BODY: (u32, u32) = (0, 0);
// BssOption, not Option, for this and the other big Option statics/deck fields: its
// empty state is all-zero bytes, so they live in .bss instead of .data (which the image
// would also carry in flash; see //firmware/bss).
static mut PLAYER: BssOption<Player> = BssOption::NONE;


// -- effects VM (fx_vm) -------------------------------------------------------
// The active `.fxb` lives in a fixed static buffer the C++ side copies the
// upload into (lm_fx_load); the parsed Program borrows it fresh each call
// (a cheap header parse, like the wasm preview) so nothing is self-referential.
// The Vm holds the persistent uniforms + state across frames. Bounded execution
// (docs/design/effects-runtime.md) guards every invocation: a per-call
// instruction budget (primary) and a wall-time deadline flag a hardware timer
// raises (secondary).

/// Max `.fxb` the player will hold. A compiled effect is small (bytecode +
/// manifest) — a rich shader is well under 2 KiB. Keep this tight: it is static
/// RAM out of the heap pool the TLS record buffers need (mbedtls_ssl_setup
/// fails with -0x7F00 when the heap can't spare ~28 KiB for a session).
/// submit_effect rejects a larger upload with `effect_too_large`. Per chip, from
/// led_caps.bzl: 4 KiB on the C6 (and the host tests), 16 KiB on the P4, 1 MiB on the
/// desktop host player (`:player_ffi_host_player`): it has the RAM for any effect.
const FX_MAX_BYTES: usize = parse_cap(env!("LM_FX_MAX_BYTES"));
/// The welcome feature that says [`FX_MAX_BYTES`]: "fx_max=4096" on a C6.
const FX_MAX_FEATURE: &str = concat!("fx_max=", env!("LM_FX_MAX_BYTES"));

// -- FX decks (docs/design/uniform-keypoints.md) -----------------------------
// Two effects run at once — deck A (0) and deck B (1) — and lm_fx_shade blends
// their per-LED output by the global crossfade. Deck A is resident and is the
// only persisted deck (boot resumes it); the JIT is deck-A only, and OSC drives
// the visible deck (#402). Deck B lives in FX_AUX, a union with the video-texture
// delta buffer: loading deck B evicts a video stream, and set_texture is dropped
// while deck B is loaded, so the two cost max(), not sum() (the mutex is explicit
// in the type).

const N_DECKS: usize = 2;
const DECK_A_IDX: usize = 0;
const DECK_B_IDX: usize = 1;

/// One deck's loaded effect: the `.fxb` and its parsed Program (cached at load),
/// its VM, which context mirrors it reads, its identity and its keypoint
/// blend state.
struct DeckState {
    bytes: [u8; FX_MAX_BYTES],
    len: usize,
    /// `bytes[..len]` parsed once at load (after the JIT patch), so the per-LED
    /// shade and per-frame update don't re-parse the header on every call. It
    /// borrows `bytes` (static storage): fx_load clears it before rewriting the
    /// bytes and fx_clear drops it.
    prog: Option<Program<'static>>,
    vm: BssOption<FxVm>,
    /// ACTIVE = the render loop drives it. An upload with `activate=false` parks
    /// the effect (loaded, validated) without taking over rendering.
    active: bool,
    /// Reads the per-LED fixed context cache (`LoadCtxFix`); all-float effects
    /// skip the per-LED fixed-mirror build entirely (FUG-122).
    uses_ctxfix: bool,
    /// Reads `led.uv` (else the per-LED soft-float uv projection is skipped).
    uses_uv: bool,
    /// Reads the room frame (`led.room`, `room.min/max`).
    uses_room: bool,
    /// effect_id of the submit that loaded it (keypoints are stored under it;
    /// deck A's also pins the PerfReport identity).
    id: [u8; 64],
    id_len: usize,
    /// Hash of the loaded `.fxb` (PerfReport identity, deck A).
    hash: u32,
    /// The program's state layout (`Program::layout_hash`, before the JIT patch): a mesh
    /// catch-up's `set_fx_state` restores `shared state` only into the same layout.
    state_hash: u32,
    /// Seconds a restored `shared state` snapshot is behind this fixture's clock: the
    /// next update() runs with this much more `dt`, then it is 0.
    catchup_dt: f32,
    /// This deck's slice of FX_ARENA (deck A from the front, B from the back).
    arena_off: usize,
    arena_len: usize,
    /// Keypoint blend rules + cached sources + morph (ledmapper_keypoint).
    morph: Morph,
    /// Per-LED shade() scratch, reused across LEDs: fx_shade_one overwrites every
    /// field this deck's program can read (the base fields always, the fixed /
    /// room mirrors when `uses_ctxfix` / `uses_room` say so), so it needn't
    /// re-zero the struct per LED. Reset on load so no previous effect's values
    /// leak.
    shade_led: BssOption<FxLed>,
    /// LED groups: the link region this deck's core is bound to (gm.rs).
    link: gm::DeckLink,
}

impl DeckState {
    const EMPTY: DeckState = DeckState {
        bytes: [0; FX_MAX_BYTES],
        len: 0,
        prog: None,
        vm: BssOption::NONE,
        active: false,
        uses_ctxfix: false,
        uses_uv: false,
        uses_room: false,
        id: [0; 64],
        id_len: 0,
        hash: 0,
        state_hash: 0,
        catchup_dt: 0.0,
        arena_off: 0,
        arena_len: 0,
        morph: Morph::new(),
        shade_led: BssOption::NONE,
        link: gm::DeckLink::EMPTY,
    };

    fn loaded(&self) -> bool {
        self.len > 0 && self.vm.is_some()
    }

    fn renders(&self) -> bool {
        self.active && self.loaded()
    }

    fn effect_id(&self) -> &str {
        core::str::from_utf8(&self.id[..self.id_len]).unwrap_or("")
    }
}

static mut DECK_A: DeckState = DeckState::EMPTY;

// -- FUG-82: framerate autoscaler ----------------------------------------------
//
// The render loop measures every effect frame's cost (update + shade of BOTH
// decks + the crossfade blend, or the strip transmit if that is longer) and
// feeds it to one `FpsController` (//firmware/fps), which picks the target FPS
// on a 5-fps ladder (25..80) keeping 5% headroom. An effect (or deck pairing)
// that can't hold even the floor or an app-pinned rate is never parked: it keeps
// rendering as fast as it can and fps_state reports it `lagging`. The search
// restarts whenever what renders changes (a load, clear or (de)activation on
// either deck; FPS_GEN), so each program — or deck pairing — finds its own rung;
// the app's pin survives that. All under the player_mutex, like the perf ring.
static mut FPS: FpsController = FpsController::new();
/// Bumped by every change to what renders (fx_load / fx_clear / fx_set_active);
/// the render side resets the controller when it differs from FPS_SEEN_GEN.
static mut FPS_GEN: u32 = 0;
static mut FPS_SEEN_GEN: u32 = 0;
/// The lag state last reported: a change is pushed to the app once
/// (lm_fps_take_lag_notify -> an unsolicited fps_state), as an advisory.
static mut FPS_LAG_REPORTED: bool = false;

/// What renders changed: restart the autoscaler's search on the next frame.
unsafe fn fps_invalidate() {
    FPS_GEN = FPS_GEN.wrapping_add(1);
}

// -- FUG-125: on-device JIT ---------------------------------------------------
//
// At effect load the firmware scans the (interpreter) bytecode for hot
// straight-line integer/fixed blocks (fx_jit::plan_blocks_into), compiles each to
// a short RV32 PIC segment, copies the segments into ONE executable IRAM block,
// patches `Op::JitCall` over each block's first bytes in FX_BYTES, and installs a
// JitBlock table on the VM. The interpreter runs everything else and is the
// fallback. Toggle at runtime with `lm_fx_set_jit_enabled` (for the HITL A/B).

// Small, bounded JIT state. This device is heap-critically-tight (TLS needs
// ~28 KB), so the footprint is kept minimal: the segments are compiled DIRECTLY
// into the firmware's 2 KB exec region (no separate scratch/copy), and the
// planning scratch below totals ~1.4 KB. Programs whose code exceeds
// JIT_MAX_CODE stay fully interpreted.
const MAX_JIT_BLOCKS: usize = 8;
const MAX_JIT_CONSTS: usize = 64;
const JIT_MAX_CODE: usize = 1024;

// Default ON (FUG-125 follow-up): the on-device RV32IM JIT ships enabled — the
// 3.4 KB of JIT statics are always linked regardless, so enabling is heap-neutral
// and buys ~2.1x on hot straight-line integer/fixed blocks. The bounded-W^X PMP
// carve-out arms lazily on the first JIT-able effect load (lm_jit_arm's g_jit_armed
// guard). Toggle at runtime via lm_fx_set_jit_enabled + reload (fxjitbench A/B).
// NOTE: fx_bench's golden is the INTERPRETER's per-opcode cost on canonical
// bytecode, and the app's offline cost model is interpreter-calibrated — both now
// diverge from what the shipped firmware runs. See WORKLOG / FUG-125 follow-up.
static mut FX_JIT_ENABLED: bool = true;
static mut FX_JIT_BLOCKS: [JitBlock; MAX_JIT_BLOCKS] =
    [JitBlock { func: jit_noop, end: 0, net_delta: 0, reach: 0 }; MAX_JIT_BLOCKS];
static mut FX_JIT_N: usize = 0;
// Diagnostics for the HITL bring-up: how many blocks the planner found + the
// segment words used. Surfaced via lm_fx_jit_diag.
static mut FX_JIT_DIAG_PLANS: u32 = 0;
static mut FX_JIT_DIAG_WORDS: u32 = 0;
static mut FX_JIT_DIAG_ALLOC_OK: u32 = 0;
static mut FX_JIT_CONSTS: [i32; MAX_JIT_CONSTS] = [0; MAX_JIT_CONSTS];
static mut FX_JIT_PLANS: [PlanOut; MAX_JIT_BLOCKS] = [PlanOut {
    start: 0,
    end: 0,
    net_delta: 0,
    reach: 0,
    code_off: 0,
    code_len: 0,
}; MAX_JIT_BLOCKS];
// Branch-target bitset scratch for the planner (132 B; a bool per byte was 1,025 B of boot heap).
static mut FX_JIT_TARGETS: [u32; target_words(JIT_MAX_CODE)] = [0; target_words(JIT_MAX_CODE)];
/// Per installed block: its offset in DECK_A.bytes + the 3 bytes the JitCall
/// patch replaced (fxdbg.rs restores them; 24 B).
static mut FX_JIT_ORIG: [(u16, [u8; 3]); MAX_JIT_BLOCKS] = [(0, [0; 3]); MAX_JIT_BLOCKS];

/// Placeholder segment for the never-called table slots (a real segment always
/// overwrites the slots we install). Must be a valid function, not null.
unsafe extern "C" fn jit_noop(_stack: *mut i32, _locals: *mut i32, _consts: *const i32, _state: *mut i32) {}

// Executable-memory primitives, provided by the C++ firmware: a fixed 2 KB
// static region the Rust side compiles segments straight into, made RWX by a
// spare RISC-V PMP entry (`lm_jit_arm`), plus the instruction-stream sync. Host
// builds can't execute RV32, so `lm_jit_region_words` returns 0 there and the JIT
// installs nothing; these host stubs just satisfy the linker.
#[cfg(target_arch = "riscv32")]
extern "C" {
    fn lm_jit_region_ptr() -> *mut u32;
    fn lm_jit_region_words() -> usize;
    fn lm_jit_arm();
    fn lm_jit_sync_icache();
}
#[cfg(not(target_arch = "riscv32"))]
unsafe fn lm_jit_region_ptr() -> *mut u32 {
    core::ptr::null_mut()
}
#[cfg(not(target_arch = "riscv32"))]
unsafe fn lm_jit_region_words() -> usize {
    0
}
#[cfg(not(target_arch = "riscv32"))]
unsafe fn lm_jit_arm() {}
#[cfg(not(target_arch = "riscv32"))]
unsafe fn lm_jit_sync_icache() {}

/// Build (or tear down) the JIT for the freshly-loaded `prog` and install it on
/// `vm`. A no-op that clears the table when the JIT is disabled, the program is
/// too big / has too many consts, or no hot block is found — the VM then purely
/// interprets. Compiles the segments straight into the exec region (no heap, no
/// scratch copy).
///
/// # Safety
/// Call from `lm_fx_load` after `FX_BYTES`/`DECK_A.len` are set and `prog` was parsed
/// from them; mutates `FX_BYTES` (patches `JitCall`) and the JIT statics.
unsafe fn fx_build_jit(prog: &Program, vm: &mut FxVm) {
    FX_JIT_N = 0;
    vm.clear_jit();
    FX_JIT_DIAG_PLANS = 0;
    FX_JIT_DIAG_WORDS = 0;
    FX_JIT_DIAG_ALLOC_OK = 0;
    if !FX_JIT_ENABLED {
        return;
    }
    let region_words = lm_jit_region_words();
    let region_ptr = lm_jit_region_ptr();
    if region_words == 0 || region_ptr.is_null() {
        return; // host / no exec region
    }

    // Aligned i32 mirror of the const pool (the segments' `a2` base).
    let craw = prog.consts_raw();
    // Mirror at most MAX_JIT_CONSTS words; blocks that read past them are
    // skipped by the planner instead of the whole program going uncompiled.
    let n_consts = (craw.len() / 4).min(MAX_JIT_CONSTS);
    let consts = &mut *addr_of_mut!(FX_JIT_CONSTS);
    for i in 0..n_consts {
        consts[i] = i32::from_le_bytes([craw[i * 4], craw[i * 4 + 1], craw[i * 4 + 2], craw[i * 4 + 3]]);
    }

    let code = prog.code();
    let code_len = code.len();
    if code_len + 1 > JIT_MAX_CODE {
        return; // too big to plan with the bounded scratch — interpret it
    }
    // Byte offset of the code section within FX_BYTES, so we can patch JitCall.
    let code_off = code.as_ptr() as usize - addr_of!(DECK_A.bytes) as usize;

    // Compile the hot blocks STRAIGHT into the exec region (no scratch/copy).
    let region = core::slice::from_raw_parts_mut(region_ptr, region_words);
    let n = {
        let targets = &mut (*addr_of_mut!(FX_JIT_TARGETS))[..target_words(code_len)];
        for t in targets.iter_mut() {
            *t = 0;
        }
        plan_blocks_into_consts(code, targets, &mut *addr_of_mut!(FX_JIT_PLANS), region, n_consts)
    };
    FX_JIT_DIAG_PLANS = n as u32;
    if n == 0 {
        return;
    }
    // Segments now live in the region: arm the PMP W^X carve-out + sync i-stream.
    lm_jit_arm();
    lm_jit_sync_icache();

    // Build the block table + patch JitCall over each block's first 3 bytes.
    let blocks = &mut *addr_of_mut!(FX_JIT_BLOCKS);
    let plans = &*addr_of!(FX_JIT_PLANS);
    let fxb = &mut *addr_of_mut!(DECK_A.bytes);
    let mut installed = 0usize;
    let mut used_words = 0usize;
    for p in plans.iter().take(n) {
        if installed >= MAX_JIT_BLOCKS {
            break;
        }
        let p = *p;
        // SAFETY: region_ptr+code_off is the compiled+synced segment for this block.
        let func: JitFn = core::mem::transmute::<*mut u32, JitFn>(region_ptr.add(p.code_off as usize));
        blocks[installed] = JitBlock { func, end: p.end, net_delta: p.net_delta, reach: p.reach };
        let at = code_off + p.start as usize;
        // Keep the bytes the patch overwrites: the FX debugger un-patches them to
        // serve the .fxb as uploaded and to run the deck on the interpreter.
        (*addr_of_mut!(FX_JIT_ORIG))[installed] = (at as u16, [fxb[at], fxb[at + 1], fxb[at + 2]]);
        fxb[at] = ledmapper_fx_vm::Op::JitCall as u8;
        fxb[at + 1] = (installed & 0xff) as u8;
        fxb[at + 2] = ((installed >> 8) & 0xff) as u8;
        installed += 1;
        used_words = used_words.max(p.code_off as usize + p.code_len as usize);
    }
    FX_JIT_DIAG_WORDS = used_words as u32;
    FX_JIT_DIAG_ALLOC_OK = 1;
    FX_JIT_N = installed;
    vm.set_jit(&blocks[..installed], consts.as_ptr());
}

/// Native OSC control (FUG-121). The VISIBLE deck's uniform manifest reduced to
/// a `name -> (slot, width)` table, so the per-packet path is a table scan, not a
/// JSON parse. It is built from deck `OSC_TABLE_DECK`: eagerly when that deck
/// loads, else lazily (once) when the visible deck changes (#402 — after a
/// crossfade to deck B, OSC follows B). A per-axis / per-element message
/// (`/tint/x`, `/pose/12`) writes only the components it names, into the deck(s)
/// `osc_targets` picks, so the others keep THAT deck's VM values — nothing is
/// carried from one deck's slots to the other's. `OSC_BY_NAME` toggles name
/// resolution vs raw slot-index addressing (`false` = the slot-only fallback /
/// the A-B benchmark leg).
static mut OSC_TABLE: PortTable = PortTable::empty();
static mut OSC_BY_NAME: bool = true;
/// The deck `OSC_TABLE` was built for.
static mut OSC_TABLE_DECK: usize = DECK_A_IDX;
/// `OSC_TABLE` no longer matches `OSC_TABLE_DECK`'s program (it was cleared, or
/// nothing has built it yet): the next OSC rebuilds it.
static mut OSC_TABLE_STALE: bool = true;
/// The deck a crossfade in progress is heading to (the INCOMING deck): the last
/// deck activated, then the direction the crossfade position last moved.
static mut OSC_XF_TOWARD: usize = DECK_A_IDX;
/// OSC received on the netstack build's UDP :9000, latest value per address,
/// applied at the next frame boundary (lm_osc_post / lm_osc_drain). The ~730 B
/// mailbox is NOT a static: the firmware heap-allocates it on the first OSC
/// datagram (lm_osc_mailbox_bytes / lm_osc_mailbox_bind), so a board that never
/// sees OSC pays nothing and the boot-time LED sizing (board.max_leds, derived
/// from the heap left after the image's .data/.bss) is untouched.
/// 12 entries on the C6 (60 B each). The P4 has the internal RAM for 32: a host
/// driving several mat4 uniforms (4 entries each) per frame overflowed 12 and
/// dropped whole matrices (lamp stutter).
#[cfg(not(lm_ota_inapp))]
type OscMailbox = osc::Mailbox<12>;
#[cfg(lm_ota_inapp)]
type OscMailbox = osc::Mailbox<32>;
/// OSC counters since boot for the console (lm_osc_stats): datagrams posted,
/// messages kept, frames whose drain applied something, most entries waiting at
/// one drain. Touched only under the firmware's OSC critical section.
static mut OSC_RX: u32 = 0;
static mut OSC_POSTED: u32 = 0;
static mut OSC_DRAINS: u32 = 0;
static mut OSC_FILL_MAX: u32 = 0;
static mut OSC_MAILBOX: *mut OscMailbox = core::ptr::null_mut();

/// The OSC mailbox, if one has been bound.
unsafe fn osc_mailbox() -> Option<&'static mut OscMailbox> {
    (*addr_of!(OSC_MAILBOX)).as_mut()
}

/// The deck OSC drives (#402): the one the crossfade fully shows, or mid-fade the
/// INCOMING one (`toward`). `a` / `b`: whether deck A / B renders (loaded and
/// active) — a lone rendering deck shows at full whatever the position; at an
/// endpoint only that deck shades (lm_fx_shade). None: nothing renders. Pure, so
/// the host test pins the rule.
pub fn osc_visible_deck(a: bool, b: bool, pos: f32, toward: usize) -> Option<usize> {
    match (a, b) {
        (false, false) => None,
        (true, false) => Some(DECK_A_IDX),
        (false, true) => Some(DECK_B_IDX),
        (true, true) if pos <= 0.0 => Some(DECK_A_IDX),
        (true, true) if pos >= 1.0 => Some(DECK_B_IDX),
        (true, true) => Some(if toward == DECK_B_IDX { DECK_B_IDX } else { DECK_A_IDX }),
    }
}

/// Where a crossfade moving from `cur` to `new` is heading (`toward` when it
/// doesn't move): up = deck B incoming, down = deck A. Pure (host-tested).
pub fn osc_xf_toward(cur: f32, new: f32, toward: usize) -> usize {
    if new > cur {
        DECK_B_IDX
    } else if new < cur {
        DECK_A_IDX
    } else {
        toward
    }
}

/// Whether both decks hold the same effect: the same non-empty id and the same
/// uniform manifest (so one name table addresses both).
unsafe fn osc_decks_same_effect() -> bool {
    let (Some(pa), Some(pb)) = (deck(DECK_A_IDX), deck(DECK_B_IDX)) else { return false };
    if !(*pa).loaded() || !(*pb).loaded() || (*pa).id_len == 0 {
        return false;
    }
    if (*pa).id[..(*pa).id_len] != (*pb).id[..(*pb).id_len] {
        return false;
    }
    match ((*pa).prog.as_ref(), (*pb).prog.as_ref()) {
        (Some(x), Some(y)) => x.manifest == y.manifest,
        _ => false,
    }
}

/// (Re)build the OSC table for deck `d`'s program.
unsafe fn osc_bind_deck(d: usize) {
    *addr_of_mut!(OSC_TABLE) = match deck(d).and_then(|p| (*p).prog.as_ref()) {
        Some(prog) => osc::parse_manifest(prog.manifest),
        None => PortTable::empty(),
    };
    OSC_TABLE_DECK = d;
    OSC_TABLE_STALE = false;
}

/// The decks an OSC write lands on (bit `d` = deck `d`; 0 = none): the visible
/// deck, plus the other one when both hold the same effect (a crossfade between
/// two copies stays in sync). Points `OSC_TABLE` at the visible deck first.
unsafe fn osc_targets() -> u8 {
    let a = deck_renders(DECK_A_IDX);
    let b = deck_renders(DECK_B_IDX);
    let pos = if b { player().crossfade() } else { 0.0 };
    let Some(v) = osc_visible_deck(a, b, pos, OSC_XF_TOWARD) else { return 0 };
    let same = b && osc_decks_same_effect();
    if OSC_TABLE_STALE || (v != OSC_TABLE_DECK && !same) {
        osc_bind_deck(v);
    } else if v != OSC_TABLE_DECK {
        // A copy of the same effect shares the table: switching between the two
        // keeps it as is.
        OSC_TABLE_DECK = v;
    }
    let mut mask = 1u8 << v;
    if same {
        mask |= 1u8 << (1 - v);
    }
    mask
}

/// The OSC sink: `vals` into `slot` on every deck in `mask`.
unsafe fn osc_write(mask: u8, slot: u16, vals: &[f32]) {
    for d in 0..N_DECKS {
        if mask & (1u8 << d) == 0 {
            continue;
        }
        if let Some(vm) = deck(d).and_then(|p| (*p).vm.as_mut()) {
            vm.set_uniform(slot as usize, vals);
        }
    }
}
/// Hidden-buffer/texture arena for the fx VM (LoadBuf/StoreBuf). 24 KB, now
/// BYTE-addressed (FUG-10 packed storage) so narrow elements pack tightly — a
/// fixed8 vec4 trail on 256 LEDs is 1 KB, an f32 one 4 KB; the VM clamps a
/// program that would need more. Static, so its pointer is stable for the
/// process; bound once per effect load. Persists across frames (buffer
/// semantics) and is zeroed on (re)load for a clean start. The desktop host
/// player (`:player_ffi_host_player`) overrides the size with the
/// `LM_FX_ARENA_BYTES` rustc_env: its per-LED buffers span a far larger map.
const FX_ARENA_BYTES: usize = match option_env!("LM_FX_ARENA_BYTES") {
    Some(s) => parse_cap(s),
    None => 24 * 1024, // 24 KB
};
static mut FX_ARENA: [u8; FX_ARENA_BYTES] = [0; FX_ARENA_BYTES];

// -- per-LED memo cache (fx_compiler::memo / fx_vm LoadLedCache) --------------
// An effect's LED-invariant subexpressions (atan2(pos.x,pos.z), hash(idx), …)
// are cached per LED in the SPARE tail of the deck's FX_ARENA slice, after its
// buffers — no new RAM: a deck binds only the best prefix of the compiler's
// priority-ordered groups that fits (Program::led_cache_fit), and nothing at all
// when the arena is full (the effect then runs uncached, exactly as before).
// The cache is keyed by LED index for the CURRENT map, so it is invalidated
// (re-bound) whenever the map/topology changes or the LED count does.
/// LED count the deck caches are bound for (the last lm_fx_update's count).
static mut FX_MEMO_LEDS: usize = 0;
/// A map/topology upload changed the per-LED attributes: re-bind (= invalidate)
/// every deck's cache before the next shade sweep.
static mut FX_MEMO_DIRTY: bool = false;

/// Previous quantized video-texture frame, for set_texture DELTA (XOR) decoding.
/// One buffer — video streams target a single texture at a time. A frame whose
/// quantized byte size exceeds this is dropped (keep the transport small).
const FX_TEX_PREV_MAX: usize = 8 * 1024;

/// The mode-exclusive aux region: EITHER the video delta buffer OR deck B
/// (never both — see the FX decks note above). `FX_AUX_OWNER` is the tag.
#[repr(C)]
union FxAux {
    video: [u8; FX_TEX_PREV_MAX],
    deck_b: core::mem::ManuallyDrop<DeckState>,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum AuxOwner {
    Free,
    Video,
    DeckB,
    /// Split in two halves, each holding one whole frame (see [`Half`]): an effect upload
    /// arriving, a frame read back from flash for its dispatch, or a frame lent to the
    /// littlefs writer until it is saved. Two halves let a new upload arrive while the last
    /// one is still being saved (someone editing live pushes every second or two; a save takes
    /// up to 1.5 s at 560+560). The frame is decoded in one piece without a heap block of its
    /// size, which a fragmented heap often lacks (a 4,011 B effect at 560+560 with the mesh
    /// on: 9.5 KB free, largest block 2.5 KB; HITL 12-28).
    Halves,
}

/// What one half of the aux region holds (Halves).
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
#[repr(u8)]
pub(crate) enum Half {
    Free = 0,
    /// An effect upload arriving (lm_upload_stage .. lm_upload_unstage).
    Upload = 1,
    /// A frame read back from flash (boot replay, a stored effect's load), for its dispatch.
    Stage = 2,
    /// Lent to the write queue (lm_aux_lend): the writer task saves it, then gives it back
    /// (lm_aux_return, from the writer task: the only transition another task makes).
    Save = 3,
}

/// One half: the largest frame an upload or a read-back holds there.
pub(crate) const AUX_HALF: usize = core::mem::size_of::<FxAux>() / 2;
// Both halves hold the largest frame the transports take (upload_ram.h kRxCap: the effect
// limit 4,096 B + 512 B of envelope).
const _: () = assert!(AUX_HALF >= 4096 + 512);

/// An upload that sent no window for this long is stuck: anyone else may take its half (its
/// next window is answered no_memory). A scheduled effect, a crossfade or a video stream
/// never waits on an abandoned upload for more than this (main.cpp frees its other state
/// after 15 s).
pub(crate) const AUX_UPLOAD_STALE_MS: u32 = 3000;

/// THE rule for who may take the aux region from whom: every change of its owner goes
/// through [`aux_claim`] / [`aux_half_claim`] / [`aux_release`], which apply it. `owner` is
/// the region's owner, `who` the requester (Halves: a half for an upload or a read-back);
/// for Halves owners, `halves` = what the two halves hold, `stale`: the holding upload is
/// stuck, `video_idle`: no video frame is queued. A half lent to the writer is never taken:
/// its frame is being saved (main.cpp may cancel a save still queued, a newer effect's save
/// replaces it).
pub(crate) fn aux_rule(owner: AuxOwner, who: AuxOwner, halves: [Half; 2], stale: bool, video_idle: bool) -> bool {
    use AuxOwner::*;
    // A half that is free now, or held by a stuck upload (it is taken from it).
    let gone = |h: Half| h == Half::Free || (h == Half::Upload && stale);
    match (owner, who) {
        (Free, _) => true,
        (Video, Video) | (DeckB, DeckB) => true,
        // Deck B evicts a video stream (set_texture is dropped while deck B is loaded).
        (Video, DeckB) => true,
        // A half from a video stream with nothing queued (the next set_texture starts from
        // black, as any fresh claim does).
        (Video, Halves) => video_idle,
        // A free half (or a stuck upload's).
        (Halves, Halves) => gone(halves[0]) || gone(halves[1]),
        // The whole region only when neither half holds anything live: a live upload, a
        // read-back in dispatch or a save in progress keeps it (a deck-B load then cuts onto
        // deck A, a video frame is dropped).
        (Halves, DeckB | Video) => gone(halves[0]) && gone(halves[1]),
        // Nothing takes a loaded deck B; video doesn't.
        _ => false,
    }
}

static mut FX_AUX: FxAux = FxAux { video: [0; FX_TEX_PREV_MAX] };
static mut FX_AUX_OWNER: AuxOwner = AuxOwner::Free;
/// The halves (Halves): written by the loop task, except Save -> Free by the writer.
static AUX_HALF_STATE: [AtomicU8; 2] = [AtomicU8::new(0), AtomicU8::new(0)];
/// The half the upload holds, and when it last sent a window (main.cpp's millis(), from
/// lm_upload_stage / lm_upload_touch / lm_aux_stage / lm_player_handle).
static mut AUX_UPLOAD_HALF: Option<usize> = None;
static mut AUX_STAGE_HALF: Option<usize> = None;
static mut AUX_UPLOAD_MS: u32 = 0;
static mut AUX_NOW_MS: u32 = 0;
/// A crossfade target loaded onto deck A without the fade (the region was busy): main.cpp
/// logs it (lm_fx_take_cut_note).
static mut FX_CUT_NOTE: bool = false;

fn half_of(v: u8) -> Half {
    match v {
        1 => Half::Upload,
        2 => Half::Stage,
        3 => Half::Save,
        _ => Half::Free,
    }
}

unsafe fn halves() -> [Half; 2] {
    [
        half_of(AUX_HALF_STATE[0].load(AtOrd::Acquire)),
        half_of(AUX_HALF_STATE[1].load(AtOrd::Acquire)),
    ]
}

unsafe fn upload_stale() -> bool {
    AUX_NOW_MS.wrapping_sub(AUX_UPLOAD_MS) >= AUX_UPLOAD_STALE_MS
}

/// Halves with both halves given back (the writer returns a half on its own task): Free.
unsafe fn aux_settle() {
    if FX_AUX_OWNER == AuxOwner::Halves && halves() == [Half::Free, Half::Free] {
        FX_AUX_OWNER = AuxOwner::Free;
        AUX_UPLOAD_HALF = None;
        AUX_STAGE_HALF = None;
    }
}

/// A stuck upload's half, taken from it (its next window learns so: lm_upload_touch).
unsafe fn aux_drop_stale_upload() {
    if let Some(i) = AUX_UPLOAD_HALF {
        if upload_stale() && half_of(AUX_HALF_STATE[i].load(AtOrd::Acquire)) == Half::Upload {
            AUX_HALF_STATE[i].store(Half::Free as u8, AtOrd::Release);
            AUX_UPLOAD_HALF = None;
        }
    }
}

/// Take the whole region for deck B or video, by [`aux_rule`]. Taking it from video resets
/// the queue.
unsafe fn aux_claim(who: AuxOwner) -> bool {
    aux_settle();
    let owner = FX_AUX_OWNER;
    if !aux_rule(owner, who, halves(), upload_stale(), TEX_Q.len == 0) {
        return false;
    }
    if owner == AuxOwner::Halves {
        aux_drop_stale_upload();
        aux_settle();
    }
    if FX_AUX_OWNER != who {
        if FX_AUX_OWNER == AuxOwner::Video {
            tex_queue_reset();
        }
        FX_AUX_OWNER = who;
    }
    true
}

/// A half for an upload or a read-back (`what`), by [`aux_rule`]: its index.
unsafe fn aux_half_claim(what: Half) -> Option<usize> {
    aux_settle();
    let owner = FX_AUX_OWNER;
    if !aux_rule(owner, AuxOwner::Halves, halves(), upload_stale(), TEX_Q.len == 0) {
        return None;
    }
    if owner == AuxOwner::Video {
        tex_queue_reset();
    }
    if owner != AuxOwner::Halves {
        FX_AUX_OWNER = AuxOwner::Halves;
        AUX_HALF_STATE[0].store(0, AtOrd::Release);
        AUX_HALF_STATE[1].store(0, AtOrd::Release);
    }
    let h = halves();
    let i = if h[0] == Half::Free {
        0
    } else if h[1] == Half::Free {
        1
    } else {
        aux_drop_stale_upload();
        let h = halves();
        if h[0] == Half::Free {
            0
        } else if h[1] == Half::Free {
            1
        } else {
            return None;
        }
    };
    AUX_HALF_STATE[i].store(what as u8, AtOrd::Release);
    Some(i)
}

unsafe fn aux_half_ptr(i: usize) -> *mut u8 {
    (addr_of_mut!(FX_AUX) as *mut u8).add(i * AUX_HALF)
}

/// Give a half back, if it still holds `what`.
unsafe fn aux_half_release(i: usize, what: Half) {
    let _ = AUX_HALF_STATE[i].compare_exchange(what as u8, 0, AtOrd::AcqRel, AtOrd::Acquire);
    aux_settle();
}

/// Give the whole region back, if `who` still holds it.
unsafe fn aux_release(who: AuxOwner) {
    if FX_AUX_OWNER == who {
        FX_AUX_OWNER = AuxOwner::Free;
    }
}

/// Deck `d` as it can load now: a deck-B (crossfade) load onto deck A, without the fade,
/// while a half holds a live upload, a read-back or a save. The user asked for the effect;
/// a cut beats "too busy" (logged by main.cpp).
unsafe fn deck_or_cut(d: usize) -> usize {
    aux_settle();
    if d != DECK_B_IDX || FX_AUX_OWNER == AuxOwner::DeckB {
        return d;
    }
    if aux_rule(FX_AUX_OWNER, AuxOwner::DeckB, halves(), upload_stale(), TEX_Q.len == 0) {
        return d;
    }
    FX_CUT_NOTE = true;
    DECK_A_IDX
}

/// The aux region's owner (0 free, 1 video, 2 deck B, 3 halves): logs, tests.
#[no_mangle]
pub unsafe extern "C" fn lm_aux_owner() -> u32 {
    aux_settle();
    match FX_AUX_OWNER {
        AuxOwner::Free => 0,
        AuxOwner::Video => 1,
        AuxOwner::DeckB => 2,
        AuxOwner::Halves => 3,
    }
}

/// What half `i` holds (0 free, 1 upload, 2 read-back, 3 lent to the writer): logs, tests.
#[no_mangle]
pub unsafe extern "C" fn lm_aux_half(i: u32) -> u32 {
    if FX_AUX_OWNER != AuxOwner::Halves || i > 1 {
        return 0;
    }
    AUX_HALF_STATE[i as usize].load(AtOrd::Acquire) as u32
}

fn aux_owner_of(v: u32) -> AuxOwner {
    match v {
        1 => AuxOwner::Video,
        2 => AuxOwner::DeckB,
        3 => AuxOwner::Halves,
        _ => AuxOwner::Free,
    }
}

/// [`aux_rule`] through the C ABI (owner/requester as lm_aux_owner numbers, halves as
/// lm_aux_half numbers): host tests.
#[no_mangle]
pub extern "C" fn lm_aux_rule(owner: u32, who: u32, h0: u32, h1: u32, stale: u32, video_idle: u32) -> u32 {
    aux_rule(
        aux_owner_of(owner),
        aux_owner_of(who),
        [half_of(h0 as u8), half_of(h1 as u8)],
        stale != 0,
        video_idle != 0,
    ) as u32
}

/// Unload deck B (gives the aux region back): host tests.
#[no_mangle]
pub unsafe extern "C" fn lm_fx_clear_deck_b() {
    fx_clear(DECK_B_IDX);
}

/// 1 once after a crossfade target was loaded without the fade (deck_or_cut).
#[no_mangle]
pub unsafe extern "C" fn lm_fx_take_cut_note() -> u32 {
    core::mem::replace(&mut FX_CUT_NOTE, false) as u32
}

/// The deck at `d`, if it exists (deck B only while it owns the aux region).
unsafe fn deck(d: usize) -> Option<*mut DeckState> {
    match d {
        DECK_A_IDX => Some(addr_of_mut!(DECK_A)),
        DECK_B_IDX if FX_AUX_OWNER == AuxOwner::DeckB => {
            Some(addr_of_mut!(FX_AUX.deck_b) as *mut DeckState)
        }
        _ => None,
    }
}

/// Deck B's storage, claimed from the aux region (evicting a video stream).
/// Initialised IN PLACE (zeroed, then the non-zero fields) so the ~11 KB deck
/// never passes through a stack temporary.
/// None: the region is held by a live upload or a read-back (fx_load's callers resolve the
/// deck with deck_or_cut first, so this is the last guard).
unsafe fn deck_b_claim() -> Option<*mut DeckState> {
    let p = addr_of_mut!(FX_AUX.deck_b) as *mut DeckState;
    if FX_AUX_OWNER != AuxOwner::DeckB {
        if !aux_claim(AuxOwner::DeckB) {
            return None;
        }
        core::ptr::write_bytes(p as *mut u8, 0, core::mem::size_of::<DeckState>());
        addr_of_mut!((*p).vm).write(BssOption::NONE);
        addr_of_mut!((*p).prog).write(None);
        addr_of_mut!((*p).shade_led).write(BssOption::NONE);
        (*p).morph.clear();
        tex_queue_reset();
    }
    Some(p)
}

/// Video jitter buffer (SetTexture.present_at_ms): decoded frames waiting for
/// their present time, stored as packed snapshots in the aux region right after
/// the delta buffer (`FX_AUX.video[total * (1 + i)..]`), so it costs no RAM beyond
/// the 8 KB the delta buffer already owns. Slot count = what fits, up to 4.
const TEX_Q_MAX: usize = 4;
/// A frame that arrives more than this past its present time is dropped
/// (~2 frames at 30 fps): showing it would put this fixture out of step.
const TEX_LATE_DROP_MS: i64 = 66;
/// ...unless nothing has been shown for this long (a stream that is late
/// everywhere, e.g. a sender with a wrong offset, still plays, just late).
const TEX_STALE_SHOW_MS: i64 = 250;

#[derive(Clone, Copy)]
struct TexSlot {
    seq: u32,
    due: i64,
    tex_index: u64,
    format: u64,
    width: u64,
    height: u64,
}

struct TexQueue {
    slots: [TexSlot; TEX_Q_MAX],
    head: usize,
    len: usize,
    total: usize, // packed frame size the slots were laid out for
}

static mut TEX_Q: TexQueue = TexQueue {
    slots: [TexSlot { seq: 0, due: 0, tex_index: 0, format: 0, width: 0, height: 0 }; TEX_Q_MAX],
    head: 0,
    len: 0,
    total: 0,
};

/// Presentation telemetry for TextureAck.
struct TexStats {
    shown_seq: u32,
    shown_late_ms: i32,
    shown_at_dev: i64, // device ms (millis) of the last show
    dropped: u32,
    clock_jumps: u32, // device-clock steps back corrected (lm_clock_observe)
}
static mut TEX_STATS: TexStats = TexStats {
    shown_seq: 0,
    shown_late_ms: 0,
    shown_at_dev: i64::MIN / 2,
    dropped: 0,
    clock_jumps: 0,
};

/// Slots that fit beside a `total`-byte delta buffer.
fn tex_q_cap(total: usize) -> usize {
    if total == 0 {
        0
    } else {
        (FX_TEX_PREV_MAX / total).saturating_sub(1).min(TEX_Q_MAX)
    }
}

/// Forget queued frames + telemetry (a new effect / the aux region changed hands).
unsafe fn tex_queue_reset() {
    TEX_Q.len = 0;
    TEX_Q.head = 0;
    let jumps = TEX_STATS.clock_jumps; // device-lifetime, not per effect
    TEX_STATS = TexStats {
        shown_seq: 0,
        shown_late_ms: 0,
        shown_at_dev: i64::MIN / 2,
        dropped: 0,
        clock_jumps: jumps,
    };
}

/// Queue a copy of the just-decoded frame (`prev[..total]`) until `due`. A full
/// queue drops its oldest frame (counted).
#[allow(clippy::too_many_arguments)]
unsafe fn tex_queue_push(
    prev: &[u8],
    total: usize,
    seq: u32,
    due: i64,
    tex_index: u64,
    format: u64,
    width: u64,
    height: u64,
) {
    let cap = tex_q_cap(total);
    if TEX_Q.total != total {
        TEX_STATS.dropped = TEX_STATS.dropped.wrapping_add(TEX_Q.len as u32);
        TEX_Q.len = 0;
        TEX_Q.head = 0;
        TEX_Q.total = total;
    }
    if cap == 0 {
        return;
    }
    if TEX_Q.len == cap {
        TEX_Q.head = (TEX_Q.head + 1) % cap;
        TEX_Q.len -= 1;
        TEX_STATS.dropped = TEX_STATS.dropped.wrapping_add(1);
    }
    let i = (TEX_Q.head + TEX_Q.len) % cap;
    let base = addr_of_mut!(FX_AUX.video) as *mut u8;
    core::ptr::copy_nonoverlapping(prev.as_ptr(), base.add(total * (1 + i)), total);
    TEX_Q.slots[i] = TexSlot { seq, due, tex_index, format, width, height };
    TEX_Q.len += 1;
}

unsafe fn tex_note_shown(seq: u32, late_ms: i64, now_ms: i64) {
    TEX_STATS.shown_seq = seq;
    TEX_STATS.shown_late_ms = late_ms.clamp(i32::MIN as i64, i32::MAX as i64) as i32;
    TEX_STATS.shown_at_dev = now_ms;
}

fn texture_ack(seq: u32, queued: u32) -> pb::ServerMessage {
    // SAFETY: single firmware thread under the player mutex (the arm handlers).
    let (shown_seq, shown_late_ms, dropped, shown_at, clock_jumps) = unsafe {
        let shown_at = player()
            .time_base_ms()
            .map_or(TEX_STATS.shown_at_dev, |e| TEX_STATS.shown_at_dev - e);
        (
            TEX_STATS.shown_seq,
            TEX_STATS.shown_late_ms,
            TEX_STATS.dropped,
            shown_at,
            TEX_STATS.clock_jumps,
        )
    };
    let m = pb::TextureAck {
        r#seq: seq,
        r#shown_seq: shown_seq,
        r#shown_late_ms: shown_late_ms,
        r#dropped: dropped,
        r#queued: queued,
        r#shown_at_ms: shown_at.max(0) as u32,
        r#clock_jumps: clock_jumps,
    };
    pb::ServerMessage { r#msg: Some(pb::ServerMessage_::Msg::TextureAck(m)) }
}

/// Device-clock discontinuity guard. On a c6 the millis() clock was seen to step
/// BACK ~230 s mid-stream (root cause unknown; esp_timer/systimer). The steps seen
/// in CI are whole multiples of 2^24 systimer ticks (1048.576 ms) — 1 to 82 of them —
/// so the smallest one, taken across a ~50 ms frame, reads as a dt of only ~-1000 ms:
/// any step BACK counts (millis() never legitimately runs backwards). Every
/// absolute device time held here — the shared time-base epoch and the queued
/// video present times — would then sit minutes in the future: video freezes and
/// effects lose step. The render task calls this every frame with millis(); a step
/// back of more than 1 s shifts the epoch and the queue by the step (less the
/// expected frame advance), keeping effect time continuous. Returns the shift
/// applied (0 = none). Counted in TextureAck.clock_jumps so a hub can re-sync.
static mut CLOCK_LAST: i64 = 0;
static mut CLOCK_LAST_DT: i64 = 33;

/// # Safety
/// Render task, under the player mutex AND the texture-queue lock (it moves the
/// queued present times the network task's lm_tex_ingest also touches).
#[no_mangle]
pub unsafe extern "C" fn lm_clock_observe(now_ms: i64) -> i64 {
    let last = CLOCK_LAST;
    CLOCK_LAST = now_ms;
    if last == 0 {
        return 0;
    }
    let dt = now_ms - last;
    if dt < 0 {
        let shift = dt - CLOCK_LAST_DT;
        player().shift_time_base(shift);
        (*addr_of_mut!(SCHED)).shift(shift);
        xf_glide_shift(shift);
        let cap = tex_q_cap(TEX_Q.total);
        for k in 0..TEX_Q.len {
            let i = (TEX_Q.head + k) % cap.max(1);
            TEX_Q.slots[i].due += shift;
        }
        TEX_STATS.shown_at_dev += shift;
        TEX_STATS.clock_jumps = TEX_STATS.clock_jumps.wrapping_add(1);
        return shift;
    }
    if (0..1000).contains(&dt) {
        CLOCK_LAST_DT = dt.max(1);
    }
    0
}

/// Render hook (once per effect frame, under the player mutex, before update):
/// show the newest queued video frame whose present time has come; older due
/// frames are superseded (dropped). `now_ms` is the device clock (millis).
///
/// # Safety
/// Single firmware thread under the player mutex.
#[no_mangle]
pub unsafe extern "C" fn lm_tex_present(now_ms: u32) {
    if TEX_Q.len == 0 || FX_AUX_OWNER != AuxOwner::Video {
        return;
    }
    // millis() is a u32 that wraps at ~49.7 days; the queued due times were taken
    // from the same clock widened to i64, so compare in that domain.
    let now = now_ms as i64;
    let cap = tex_q_cap(TEX_Q.total);
    let mut newest: Option<usize> = None;
    while TEX_Q.len > 0 && TEX_Q.slots[TEX_Q.head].due <= now {
        if newest.is_some() {
            TEX_STATS.dropped = TEX_STATS.dropped.wrapping_add(1);
        }
        newest = Some(TEX_Q.head);
        TEX_Q.head = (TEX_Q.head + 1) % cap;
        TEX_Q.len -= 1;
    }
    if let Some(i) = newest {
        let s = TEX_Q.slots[i];
        let total = TEX_Q.total;
        let base = addr_of!(FX_AUX.video) as *const u8;
        let frame = core::slice::from_raw_parts(base.add(total * (1 + i)), total);
        tex_store(s.tex_index, s.format, s.width, s.height, frame, &[0u32; TEX_PAL_MAX]);
        tex_note_shown(s.seq, now - s.due, now);
    }
}

/// The video delta buffer, claimed from the aux region; None while deck B owns
/// it (set_texture is then dropped). A fresh claim starts from black.
unsafe fn tex_prev() -> Option<&'static mut [u8; FX_TEX_PREV_MAX]> {
    if FX_AUX_OWNER == AuxOwner::Video {
        return Some(&mut *addr_of_mut!(FX_AUX.video));
    }
    // Deck B, an upload or a read-back holds it: this frame is dropped.
    if !aux_claim(AuxOwner::Video) {
        return None;
    }
    FX_AUX.video = [0; FX_TEX_PREV_MAX];
    tex_queue_reset();
    Some(&mut *addr_of_mut!(FX_AUX.video))
}

/// A half of the aux region for an upload's frame of up to `n` bytes, or null (deck B owns
/// the region, a video stream has frames queued, both halves are busy, or an upload holds
/// one already). It is the upload's until lm_upload_unstage, or until its frame is lent to
/// the writer (lm_aux_lend). Taking it from an idle video stream ends that stream's delta
/// chain (the next set_texture starts from black, as any fresh claim does).
#[no_mangle]
pub unsafe extern "C" fn lm_upload_stage(n: usize, now_ms: u32) -> *mut u8 {
    AUX_NOW_MS = now_ms;
    aux_settle();
    if n > AUX_HALF {
        return core::ptr::null_mut();
    }
    if let Some(i) = AUX_UPLOAD_HALF {
        if FX_AUX_OWNER == AuxOwner::Halves && half_of(AUX_HALF_STATE[i].load(AtOrd::Acquire)) == Half::Upload {
            return core::ptr::null_mut(); // one upload at a time (main.cpp releases the old first)
        }
    }
    match aux_half_claim(Half::Upload) {
        Some(i) => {
            AUX_UPLOAD_HALF = Some(i);
            AUX_UPLOAD_MS = now_ms;
            aux_half_ptr(i)
        }
        None => core::ptr::null_mut(),
    }
}

/// The staged upload sent a window at `now_ms` (it is not stuck). 1: it still holds its
/// half; 0: someone took it from it while it was stuck.
#[no_mangle]
pub unsafe extern "C" fn lm_upload_touch(now_ms: u32) -> u32 {
    AUX_NOW_MS = now_ms;
    match AUX_UPLOAD_HALF {
        Some(i) if FX_AUX_OWNER == AuxOwner::Halves
            && half_of(AUX_HALF_STATE[i].load(AtOrd::Acquire)) == Half::Upload =>
        {
            AUX_UPLOAD_MS = now_ms;
            1
        }
        _ => 0,
    }
}

/// Give the upload's half back after lm_upload_stage (nothing, if it was taken from it or
/// its frame was lent to the writer).
#[no_mangle]
pub unsafe extern "C" fn lm_upload_unstage() {
    if let Some(i) = AUX_UPLOAD_HALF.take() {
        if FX_AUX_OWNER == AuxOwner::Halves {
            aux_half_release(i, Half::Upload);
        }
    }
}

/// A half for a frame of `n` bytes read back from flash, for its dispatch, or null (deck B,
/// both halves busy, a video frame queued). lm_aux_unstage gives it back.
#[no_mangle]
pub unsafe extern "C" fn lm_aux_stage(n: usize, now_ms: u32) -> *mut u8 {
    AUX_NOW_MS = now_ms;
    aux_settle();
    if n > AUX_HALF || AUX_STAGE_HALF.is_some() {
        return core::ptr::null_mut();
    }
    match aux_half_claim(Half::Stage) {
        Some(i) => {
            AUX_STAGE_HALF = Some(i);
            aux_half_ptr(i)
        }
        None => core::ptr::null_mut(),
    }
}

#[no_mangle]
pub unsafe extern "C" fn lm_aux_unstage() {
    if let Some(i) = AUX_STAGE_HALF.take() {
        if FX_AUX_OWNER == AuxOwner::Halves {
            aux_half_release(i, Half::Stage);
        }
    }
}

/// Lend the frame at `p` (`len` bytes, inside a half that holds an upload or a read-back) to
/// the write queue instead of copying it: the half is the writer's until lm_aux_return.
/// Returns the half's tag (1 or 2) for that call, or 0 (not in a half: copy it).
#[no_mangle]
pub unsafe extern "C" fn lm_aux_lend(p: *const u8, len: usize) -> u32 {
    if FX_AUX_OWNER != AuxOwner::Halves || p.is_null() {
        return 0;
    }
    let base = addr_of_mut!(FX_AUX) as *const u8 as usize;
    let a = p as usize;
    for i in 0..2 {
        let lo = base + i * AUX_HALF;
        if a < lo || a + len > lo + AUX_HALF {
            continue;
        }
        let h = half_of(AUX_HALF_STATE[i].load(AtOrd::Acquire));
        if h != Half::Upload && h != Half::Stage {
            return 0;
        }
        AUX_HALF_STATE[i].store(Half::Save as u8, AtOrd::Release);
        if AUX_UPLOAD_HALF == Some(i) {
            AUX_UPLOAD_HALF = None;
        }
        if AUX_STAGE_HALF == Some(i) {
            AUX_STAGE_HALF = None;
        }
        return i as u32 + 1;
    }
    0
}

/// The writer saved (or the queue dropped) the frame lent under `tag`: its half is free.
/// Safe from any task (one atomic step; the loop task folds the region back to Free).
#[no_mangle]
pub extern "C" fn lm_aux_return(tag: u32) {
    if tag == 1 || tag == 2 {
        let _ = AUX_HALF_STATE[tag as usize - 1].compare_exchange(
            Half::Save as u8,
            Half::Free as u8,
            AtOrd::AcqRel,
            AtOrd::Acquire,
        );
    }
}

/// The halves lent to the writer, as a bit mask (bit 0: tag 1): main.cpp drops a save still
/// queued when a new upload finds no free half and no heap block (its save replaces it).
#[no_mangle]
pub unsafe extern "C" fn lm_aux_lent() -> u32 {
    if FX_AUX_OWNER != AuxOwner::Halves {
        return 0;
    }
    let h = halves();
    (h[0] == Half::Save) as u32 | (((h[1] == Half::Save) as u32) << 1)
}

/// Both halves free (the region in halves, neither staged, uploading nor lent): a save that
/// isn't an upload's own may then take one and still leave one for the next upload.
#[no_mangle]
pub unsafe extern "C" fn lm_aux_both_free() -> bool {
    aux_settle();
    match FX_AUX_OWNER {
        AuxOwner::Free => true,
        AuxOwner::Halves => {
            let h = halves();
            h[0] == Half::Free && h[1] == Half::Free
        }
        _ => false,
    }
}

/// A half's size: the most an upload or a read-back staged there can hold.
#[no_mangle]
pub extern "C" fn lm_upload_stage_size() -> usize {
    AUX_HALF
}

/// Whether handling `frame` would claim the aux region for deck B (a submit_effect or a
/// stored effect's load onto deck B, or a transition effect's replay): such a frame can't be
/// dispatched from the aux region itself.
#[no_mangle]
pub unsafe extern "C" fn lm_fx_frame_deck_b(frame: *const u8, len: usize) -> u32 {
    if power_ffi::loading() {
        return 1;
    }
    match client_arm(core::slice::from_raw_parts(frame, len)) {
        Some(CArm::SubmitEffect(m)) => (!m.store() && deck_index(m.deck()) == DECK_B_IDX) as u32,
        Some(CArm::LoadStoredEffect(m)) => (deck_index(m.deck()) == DECK_B_IDX) as u32,
        _ => 0,
    }
}
/// Wall-time cancel flag, raised by the C++ hardware-timer callback at a
/// frame-relative deadline; the VM loop polls it and unwinds to a timeout.
static FX_DEADLINE: AtomicBool = AtomicBool::new(false);
/// Per-invocation instruction budget for one update()/shade(). Tunable from
/// C++ (lm_fx_set_budget); defaults to the VM's default.
static mut FX_BUDGET: u32 = ledmapper_fx_vm::DEFAULT_BUDGET;

// Frame context captured by lm_fx_update and reused by lm_fx_shade, so shade()
// sees the SAME time/dt/frame as update(). Shaders commonly animate by reading
// `time` directly in shade() (e.g. `fract(led.s - time*speed)`); without this
// shade() got a zero Frame and every frame looked identical (a "frozen" effect).
static mut FX_F_TIME: f32 = 0.0;
static mut FX_F_DT: f32 = 0.0;
static mut FX_F_FRAME: u32 = 0;
static mut FX_F_LEDS: u32 = 0;
// Q16.16 mirrors of time/dt, converted ONCE per frame in lm_fx_update so the
// per-LED shade sweep copies them (no soft-float per LED) — FUG-122.
static mut FX_F_TIME_FIX: i32 = 0;
/// The last frame's effect clock in Q16.16 ticks (`Frame::ticks`, D-684), for
/// the init() frame at load.
static mut FX_F_TICKS: u32 = 0;
static mut FX_F_DT_FIX: i32 = 0;
/// The whole shade() Frame, built ONCE per frame by lm_fx_update. Building it per
/// LED (`FxFrame { .., ..Default::default() }`) costs a ROM memset of its ~70-byte
/// tail on every LED once the struct outgrew LLVM's inline-zeroing threshold (the
/// room fields did it: +~230 cycles/LED on fx_bench), so shade() borrows this.
static mut FX_SHADE_FRAME: BssOption<FxFrame> = BssOption::NONE;
// The per-LED shade() scratch is per deck (DeckState::shade_led).
/// Last update() bounded-exec outcome (0=Ok, 1=Budget, 2=Timeout) — surfaced to
/// C++ for the rate-limited `[fx]` diagnostic log.
static mut FX_LAST_UPDATE_OUTCOME: u32 = 0;

// -- per-LED topology for shade() (led.seg / led.s / led.branch) --------------
// The stored topology maps each LED (StoredAssociation) to a segment + arclength
// + perpendicular offset. shade() exposes that to scripts as `led.seg` (segment
// INDEX, -1 when the LED has no association), `led.s` (normalized 0..1 arclength
// along its segment, from endpoint a) and `led.branch` (true within
// BRANCH_DIST_M of a real junction — a branch point where >=3 segments meet).
//
// We derive it ONCE per topology change into a cache in map-index order, so the
// per-LED shade() sweep is a cheap array read rather than an O(associations)
// scan every call. lm_map_led hands the render loop the map index, which is
// exactly this cache's index.

/// Cache capacity: the firmware's LED cap. One entry/LED. SINGLE SOURCE OF TRUTH
/// is //firmware/player_app:led_caps.bzl (`MAX_LEDS`), injected here as the
/// `LM_MAX_LEDS` rustc_env and as `-DLM_MAX_LEDS` into main.cpp / led_config.h.
pub const FX_TOPO_CAP: usize = parse_cap(env!("LM_MAX_LEDS"));
/// LEDs one output channel carries (led_caps.bzl `MAX_LEDS_PER_CHANNEL`).
pub const FX_MAX_LEDS_PER_CHANNEL: usize = parse_cap(env!("LM_MAX_LEDS_PER_CHANNEL"));
const _: () = assert!(FX_MAX_LEDS_PER_CHANNEL <= FX_TOPO_CAP);

/// Parse the LM_MAX_LEDS build env (a decimal literal) at compile time.
const fn parse_cap(s: &str) -> usize {
    let b = s.as_bytes();
    let mut n = 0usize;
    let mut i = 0;
    while i < b.len() {
        assert!(b[i] >= b'0' && b[i] <= b'9', "LM_MAX_LEDS must be decimal");
        n = n * 10 + (b[i] - b'0') as usize;
        i += 1;
    }
    n
}
/// An LED is "at a junction" (`led.branch`) within this arclength (meters) of a
/// segment endpoint that is a real branch point (degree >= 3).
const FX_BRANCH_DIST_M: f32 = 0.05;

/// One LED's derived topology terms, in map-index order (== led_id; the render
/// is index-based), packed into 10 bytes/entry (was 20: at 2048 LEDs that is
/// 20 KB of heap back): `seg` is the segment INDEX (position in topo.segments)
/// with [`TOPO_BRANCH`] (near a junction) in bit 14, -1 = no association; `s`
/// (normalized 0..1 arclength) and `dist` (geodesic distance from the topology
/// root, 0..1) are f32s with the low mantissa byte dropped ([`F24`]: 16-bit
/// mantissa, ~1.5e-5 relative — decoded with a shift, no soft-float on the
/// shade path); `dperp_mm` is the association's perpendicular offset in whole
/// millimetres (echoed by the stored-map dump). The association's foot arclength
/// is NOT kept: the streaming sink parks it in `s` (and the raw segment_id in
/// `seg`) until fx_rebuild_topo resolves both, and the dump re-derives it as
/// `s * segment.length`. This cache is the SOLE resident copy of the
/// associations (the raw upload is not kept).
#[derive(Clone, Copy)]
struct FxLedTopo {
    seg: i16,
    dperp_mm: i16,
    s: F24,
    dist: F24,
}
impl FxLedTopo {
    const NONE: FxLedTopo = FxLedTopo {
        seg: -1,
        dperp_mm: 0,
        s: F24::ZERO,
        dist: F24::ZERO,
    };
    /// Segment index (-1 = none), once resolved.
    #[inline]
    fn seg_index(&self) -> i16 {
        if self.seg < 0 {
            -1
        } else {
            self.seg & !TOPO_BRANCH
        }
    }
    #[inline]
    fn branch(&self) -> bool {
        self.seg >= 0 && self.seg & TOPO_BRANCH != 0
    }
}

/// Bit 14 of a resolved [`FxLedTopo::seg`]: the LED is near a junction. Segment
/// indices stay far below it (a topology's segments fit ARENA_MEM).
const TOPO_BRANCH: i16 = 0x4000;

/// An f32 stored in 3 bytes: sign, exponent and the top 15 mantissa bits (the
/// low byte is rounded away). Exact for 0 and +-1; ~1.5e-5 relative otherwise.
#[derive(Clone, Copy, PartialEq, Debug)]
struct F24([u8; 3]);
impl F24 {
    const ZERO: F24 = F24([0; 3]);
    #[inline]
    fn new(v: f32) -> F24 {
        let b = v.to_bits();
        // Round to nearest (ties away) on the dropped byte; a mantissa carry
        // into the exponent is still the correctly rounded value. Inf/NaN as is.
        let r = if b & 0x7f80_0000 == 0x7f80_0000 {
            b
        } else {
            b + 0x80
        };
        F24([(r >> 8) as u8, (r >> 16) as u8, (r >> 24) as u8])
    }
    #[inline]
    fn get(self) -> f32 {
        f32::from_bits(
            ((self.0[0] as u32) << 8) | ((self.0[1] as u32) << 16) | ((self.0[2] as u32) << 24),
        )
    }
}

/// Metres -> saturating whole millimetres (an association's d_perp).
fn mm_sat(m: f32) -> i16 {
    let v = m * 1000.0;
    (if v >= 0.0 { v + 0.5 } else { v - 0.5 }) as i16
}

/// Convert a float to Q16.16 (the canonical fixed context width, CTX_FIX_FRAC).
/// Used to build the per-LED/-frame fixed mirrors for LoadCtxFix on demand (only
/// when the loaded effect reads them), so this never grows the resident cache.
#[inline]
fn q16_16(x: f32) -> i32 {
    // Bit-exact with `(x * 65536.0) as i32`, in integer ops (~15 cycles instead
    // of a soft mul + f32->i32, ~165): the per-LED fixed mirrors take seven.
    ledmapper_fx_vm::f32_to_fix(x, 16)
}

// -- the per-LED store: sized at boot for the CONFIGURED strip -----------------
// FX_LED_TOPO (10 B/LED), FX_LED_POS (9 B/LED) and FX_LED_MAPPED (1 bit/LED) are
// NOT sized for the 2048-LED cap: the firmware allocates ONE block for them once
// at boot (before the radios fragment the heap), sized for the persisted channel
// counts (lm_led_store_bytes / lm_led_store_bind), so a 300-LED lamp pays for
// 300 LEDs. A count change past it persists and reboots into the new size
// (Player::set_led_capacity). FX_TOPO_CAP stays the hard cap.
//
// FX_LED_TOPO: the per-LED topology cache (see FxLedTopo), map-index order.
// FX_LED_POS: the flash-backed map's per-LED positions (metres), the ONLY map
// data resident at render time. Fed by the streaming submit_map decode;
// lm_map_led / get_stored_map / led.uv all read it (the raw StoredMap is gone).
// Indexed by LED id (= strip position; the render is index-based) — NOT by the
// entry's position in the uploaded list, which skips unmapped LEDs. Unmapped
// slots hold a position interpolated from their mapped neighbours (see
// fill_unmapped). Each axis is an [`F24`] (9 B/LED instead of 12; ~1.5e-5
// relative — 0.08 mm at 5 m, far under a solve's accuracy — and a shift to
// decode, so the per-LED read stays free of soft-float): use pos_get / pos_set.
// FX_LED_MAPPED: one bit per LED id, set when the uploaded map solved that LED
// (its position is measured), clear when it is interpolated.
static mut FX_LED_TOPO: *mut FxLedTopo = core::ptr::null_mut();
static mut FX_LED_POS: *mut [F24; 3] = core::ptr::null_mut();
static mut FX_LED_MAPPED: *mut u32 = core::ptr::null_mut();
/// LEDs the bound store holds (0 = none bound: no map positions are kept).
static mut FX_STORE_LEDS: usize = 0;

/// Bytes the per-LED store needs for `leds` LEDs (incl. alignment): the mapped
/// bitset (u32 words) first, then the topology cache (2-aligned), then the
/// positions.
pub const fn led_store_bytes(leds: usize) -> usize {
    leds.div_ceil(32) * 4 + leds * core::mem::size_of::<FxLedTopo>() + leds * 9
}

/// Bytes the per-LED store needs for `leds` LEDs (see [`lm_led_store_bind`]).
#[no_mangle]
pub extern "C" fn lm_led_store_bytes(leds: u32) -> usize {
    led_store_bytes(leds as usize)
}

/// Bind the per-LED store to `mem[0..bytes)` (4-aligned, from the firmware's
/// boot-time allocation) for `leds` LEDs, at most the FX_TOPO_CAP cap; it is
/// cleared (no map). Returns false when the block is too small or misaligned.
/// Call before [`lm_player_init`]; the block must live for the process.
///
/// # Safety
/// `mem` must be valid for `bytes` writes and never used elsewhere.
#[no_mangle]
pub unsafe extern "C" fn lm_led_store_bind(mem: *mut u8, bytes: usize, leds: u32) -> bool {
    let n = (leds as usize).min(FX_TOPO_CAP);
    if mem.is_null() || (mem as usize) % 4 != 0 || bytes < led_store_bytes(n) {
        return false;
    }
    let words = n.div_ceil(32);
    FX_LED_MAPPED = mem as *mut u32;
    FX_LED_TOPO = mem.add(words * 4) as *mut FxLedTopo;
    FX_LED_POS = mem.add(words * 4 + n * core::mem::size_of::<FxLedTopo>()) as *mut [F24; 3];
    FX_STORE_LEDS = n;
    mapped_store().fill(0);
    topo_store().fill(FxLedTopo::NONE);
    pos_store().fill([F24::ZERO; 3]);
    true
}

/// LEDs the per-LED store holds: map positions / topology past it aren't kept.
#[inline]
fn fx_cap() -> usize {
    unsafe { FX_STORE_LEDS }
}

#[inline]
unsafe fn topo_store() -> &'static mut [FxLedTopo] {
    if FX_STORE_LEDS == 0 {
        return &mut [];
    }
    core::slice::from_raw_parts_mut(FX_LED_TOPO, FX_STORE_LEDS)
}

#[inline]
unsafe fn pos_store() -> &'static mut [[F24; 3]] {
    if FX_STORE_LEDS == 0 {
        return &mut [];
    }
    core::slice::from_raw_parts_mut(FX_LED_POS, FX_STORE_LEDS)
}

#[inline]
unsafe fn mapped_store() -> &'static mut [u32] {
    if FX_STORE_LEDS == 0 {
        return &mut [];
    }
    core::slice::from_raw_parts_mut(FX_LED_MAPPED, FX_STORE_LEDS.div_ceil(32))
}

/// The host build's store (`host_store` feature: the host tests never allocate
/// one): the whole cap, bound by lm_player_init when nothing is.
#[cfg(feature = "host_store")]
static mut HOST_STORE: [u32; led_store_bytes(FX_TOPO_CAP).div_ceil(4)] =
    [0; led_store_bytes(FX_TOPO_CAP).div_ceil(4)];

/// LED `i`'s resident position (metres).
#[inline]
unsafe fn pos_get(i: usize) -> [f32; 3] {
    let p = &pos_store()[i];
    [p[0].get(), p[1].get(), p[2].get()]
}

#[inline]
unsafe fn pos_set(i: usize, v: [f32; 3]) {
    pos_store()[i] = [F24::new(v[0]), F24::new(v[1]), F24::new(v[2])];
}

#[inline]
unsafe fn led_mapped(i: usize) -> bool {
    mapped_store()[i / 32] & (1 << (i % 32)) != 0
}

/// Fill every unmapped LED in [0, n) with a position linearly interpolated (by
/// LED index) between its nearest mapped neighbours; an unmapped run at either
/// end of the strip clamps to the nearest mapped LED. With no mapped LED at all
/// everything stays at the origin. Interpolated points lie on the segment
/// between two mapped ones, so they never widen the map's bounding box.
unsafe fn fill_unmapped(n: usize) {
    let mut prev: Option<usize> = None;
    let mut i = 0;
    while i < n {
        if led_mapped(i) {
            prev = Some(i);
            i += 1;
            continue;
        }
        let mut next = i;
        while next < n && !led_mapped(next) {
            next += 1;
        }
        for j in i..next {
            let v = match (prev, next < n) {
                (Some(a), true) => {
                    let t = (j - a) as f32 / (next - a) as f32;
                    let (pa, pb) = (pos_get(a), pos_get(next));
                    [
                        pa[0] + (pb[0] - pa[0]) * t,
                        pa[1] + (pb[1] - pa[1]) * t,
                        pa[2] + (pb[2] - pa[2]) * t,
                    ]
                }
                (Some(a), false) => pos_get(a),
                (None, true) => pos_get(next),
                (None, false) => [0.0; 3],
            };
            pos_set(j, v);
        }
        i = next;
    }
}

/// Map XY bounding box for `led.uv` (a top-down projection of the map to 0..1):
/// `uv = (pos.xy - FX_UV_MIN) * FX_UV_INV`, clamped. Recomputed from FX_LED_POS
/// when the map changes; inv = 0 for a degenerate axis (uv 0).
static mut FX_UV_MIN: [f32; 2] = [0.0, 0.0];
static mut FX_UV_INV: [f32; 2] = [0.0, 0.0];
/// Stale flags for the two independent caches: FX_UV_READY covers the map-derived
/// uv bounds (a map upload clears it), FX_TOPO_READY covers the per-LED topology
/// resolve (a topology upload clears it + refills FX_LED_TOPO.seg with the raw
/// segment_id, which the rebuild resolves to a segment index exactly once). Kept
/// separate so a map upload never re-triggers the topology resolve (which would
/// treat an already-resolved index as an id). Rebuilt lazily before a frame.
static mut FX_TOPO_READY: bool = false;
static mut FX_UV_READY: bool = false;

// -- room frame (multi-fixture, set_fixture_pose) -----------------------------
/// The pose as an affine map, room = FX_ROOM_T + FX_ROOM_M * pos (M = scale *
/// R(q)): applied per LED in shade() while posed, for effects that read the room
/// frame. There is no per-LED room cache — at the 2048-LED cap it would cost
/// 12 KB of heap (6 B/LED); the transform is 9 multiply-adds per LED, paid only
/// by room-reading effects on a posed fixture (unposed, led.room == led.pos).
static mut FX_ROOM_M: [[f32; 3]; 3] = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];
static mut FX_ROOM_T: [f32; 3] = [0.0; 3];
/// The pose + room box match the current map + pose (FX_ROOM_GEN = the pose gen
/// they used).
static mut FX_ROOM_READY: bool = false;
static mut FX_ROOM_GEN: u32 = 0;
/// A pose is set (Frame::room_posed).
static mut FX_ROOM_POSED: bool = false;
/// room.min / room.max (room frame, m) and their Q16.16 mirrors — the host's
/// room box from the pose when given, else this fixture's own (posed) box.
static mut FX_ROOM_MIN: [f32; 3] = [0.0; 3];
static mut FX_ROOM_MAX: [f32; 3] = [0.0; 3];
static mut FX_ROOM_MIN_FIX: [i32; 3] = [0; 3];
static mut FX_ROOM_MAX_FIX: [i32; 3] = [0; 3];

// -- perf monitoring (docs/design/perf-monitoring.md) -------------------------
// A small perf ring the render task fills (one PerfFrame per rendered effect
// frame, Tier-0 cycle spans + Tier-1 opcode counts when FULL) and the phone
// drains via get_perf_report — mirroring the FrameLog/get_frame_timing pattern
// one level up. Everything is `static` and single-threaded like the rest of
// this file (render task + message handler take turns under player_mutex).
// Integer-only throughout — no float on the perf path.

/// Perf instrumentation tier. Matches `SetPerf.Mode` on the wire (OFF/BASIC/
/// FULL). BASIC = Tier 0 (cycle spans + heap + counters, always cheap). FULL =
/// Tier 0 + Tier 1 (per-opcode instruction counts + stack high-water); gated so
/// BASIC never pays the counted VM path.
const PERF_OFF: u32 = 0;
/// BASIC (Tier 0) is the wire value 1; the firmware only branches on OFF vs
/// FULL (Tier-1 gating), so BASIC needs no direct reference beyond documenting
/// the enum. Kept for parity with `SetPerf.Mode`.
#[allow(dead_code)]
const PERF_BASIC: u32 = 1;
const PERF_FULL: u32 = 2;

/// Perf ring capacity (recent PerfFrames). 16 frames ≈ 0.5 s at 30 fps — enough
/// for the live graph between polls while keeping the static cost (and the
/// stack window buffer that mirrors it) small; heap headroom matters more here
/// (see FX_MAX_BYTES). On overflow the oldest is dropped (samples_dropped),
/// exactly like FrameLog: a phone that polled too slowly learns its history
/// has gaps rather than reading smoothed data.
const PERF_RING_CAP: usize = 16;

/// Current perf mode (PERF_OFF/BASIC/FULL) and unsolicited-push interval (ms,
/// 0 = poll-only). Read by the render task to gate Tier-1 and by main.cpp to
/// pace the push.
static mut PERF_MODE: u32 = PERF_OFF;
static mut PERF_INTERVAL_MS: u32 = 0;

/// Last invocation's Tier-1 counters, latched by lm_fx_update / lm_fx_shade
/// when FULL is active (else left zero). shade counts accumulate across the
/// per-LED sweep; update is a single call. Read into the pushed PerfFrame.
static mut FX_INSTR_UPDATE: u32 = 0;
static mut FX_INSTR_SHADE: u32 = 0;
static mut FX_STACK_MAX: u16 = 0;

// The effect identity a PerfReport is pinned to (perf-monitoring.md: the
// panel/AI must know metrics belong to the running compiled script) is deck A's
// `hash` (of the loaded `.fxb`, recomputed on load) + `id` (the last submit).

/// One rendered effect frame's Tier-0/Tier-1 sample, in native firmware units
/// (CPU cycles, counts, bytes) — the ring element and the PerfReport tick.
#[derive(Clone, Copy, Default)]
struct PerfSample {
    seq: u32,
    update_cycles: u32,
    shade_cycles: u32,
    frame_cycles: u32,
    show_cycles: u32,
    led_count: u32,
    instr_update: u32,
    instr_shade: u32,
    stack_max: u32,
}

/// Ring of recent PerfSamples with the same overflow discipline as FrameLog:
/// the render task pushes; get_perf_report drains oldest-first. `overruns` and
/// `dropped_frames` are since-last-drain counters (the report resets them);
/// `samples_dropped` counts ring overflow (phone polled too slowly).
struct PerfRing {
    buf: [PerfSample; PERF_RING_CAP],
    head: usize,
    len: usize,
    /// Frames whose (frame + show) cycles exceeded the ~33 ms budget.
    overruns: u32,
    /// Frames the render task skipped (fell behind schedule).
    dropped_frames: u32,
    /// Ring-overflow drops (phone drained too slowly).
    samples_dropped: u32,
}

impl PerfRing {
    const fn new() -> Self {
        PerfRing {
            buf: [PerfSample {
                seq: 0,
                update_cycles: 0,
                shade_cycles: 0,
                frame_cycles: 0,
                show_cycles: 0,
                led_count: 0,
                instr_update: 0,
                instr_shade: 0,
                stack_max: 0,
            }; PERF_RING_CAP],
            head: 0,
            len: 0,
            overruns: 0,
            dropped_frames: 0,
            samples_dropped: 0,
        }
    }

    fn push(&mut self, s: PerfSample) {
        let tail = (self.head + self.len) % PERF_RING_CAP;
        self.buf[tail] = s;
        if self.len == PERF_RING_CAP {
            self.head = (self.head + 1) % PERF_RING_CAP; // overwrite oldest
            self.samples_dropped = self.samples_dropped.saturating_add(1);
        } else {
            self.len += 1;
        }
    }

    fn pop(&mut self) -> Option<PerfSample> {
        if self.len == 0 {
            return None;
        }
        let s = self.buf[self.head];
        self.head = (self.head + 1) % PERF_RING_CAP;
        self.len -= 1;
        Some(s)
    }

    /// Peek the i-th oldest buffered sample (for the rolling-window rollup,
    /// which summarizes without draining).
    fn get(&self, i: usize) -> Option<&PerfSample> {
        if i >= self.len {
            return None;
        }
        Some(&self.buf[(self.head + i) % PERF_RING_CAP])
    }
}

static mut PERF_RING: PerfRing = PerfRing::new();

/// Rolling-window summary computed on-device (integer min/mean/max over the
/// buffered samples), so a single poll shows a stable headroom number and the
/// AI gets a denoised value. Host-testable (pure) — see perf_rollup below.
#[derive(Clone, Copy, Default)]
struct PerfWindow {
    frame_min: u32,
    frame_mean: u32,
    frame_max: u32,
    update_mean: u32,
    shade_mean: u32,
    show_mean: u32,
}

/// Summarize a slice of samples into min/mean/max over frame_cycles plus the
/// per-phase means (integer division; empty → all zero). Pulled out as a free
/// function so it is exercised off-device by the host test.
fn perf_rollup(samples: &[PerfSample]) -> PerfWindow {
    if samples.is_empty() {
        return PerfWindow::default();
    }
    let mut w = PerfWindow {
        frame_min: u32::MAX,
        ..Default::default()
    };
    // u64 accumulators so a full window of large cycle counts can't overflow.
    let mut frame_sum: u64 = 0;
    let mut update_sum: u64 = 0;
    let mut shade_sum: u64 = 0;
    let mut show_sum: u64 = 0;
    for s in samples {
        if s.frame_cycles < w.frame_min {
            w.frame_min = s.frame_cycles;
        }
        if s.frame_cycles > w.frame_max {
            w.frame_max = s.frame_cycles;
        }
        frame_sum += s.frame_cycles as u64;
        update_sum += s.update_cycles as u64;
        shade_sum += s.shade_cycles as u64;
        show_sum += s.show_cycles as u64;
    }
    let n = samples.len() as u64;
    w.frame_mean = (frame_sum / n) as u32;
    w.update_mean = (update_sum / n) as u32;
    w.shade_mean = (shade_sum / n) as u32;
    w.show_mean = (show_sum / n) as u32;
    w
}

/// Cheap 32-bit FNV-1a of the loaded `.fxb`, so a PerfReport pins metrics to the
/// exact compiled script (perf-monitoring.md: a hot-reload can't mis-attribute
/// a frame). Truncated hash is enough — the app only needs equality.
fn fxb_hash(bytes: &[u8]) -> u32 {
    let mut h: u32 = 0x811c_9dc5;
    for &b in bytes {
        h ^= b as u32;
        h = h.wrapping_mul(0x0100_0193);
    }
    h
}

// The staticlib is linked into the Arduino app, which has no Rust runtime:
// provide the panic handler on the bare-metal target. Host tests (std)
// bring their own.
#[cfg(all(not(test), target_os = "none"))]
#[panic_handler]
fn panic(info: &core::panic::PanicInfo) -> ! {
    // The player contract is bounded errors, never panics; reaching this is a
    // firmware bug. Say where on the console, then abort(): ESP-IDF's panic
    // path reboots with reset reason PANIC, which the OTA crash-loop guard
    // (ota_app.cpp) counts, so a crash-looping image falls back to the loader
    // instead of the old `loop {}` that left the fixture dark until power-cycled.
    extern "C" {
        fn esp_rom_printf(fmt: *const u8, ...) -> i32;
        fn abort() -> !;
    }
    unsafe {
        match info.location() {
            Some(l) => {
                let f = l.file();
                esp_rom_printf(
                    b"[rust] panic at %.*s:%u\n\0".as_ptr(),
                    f.len() as i32,
                    f.as_ptr(),
                    l.line(),
                );
            }
            None => {
                esp_rom_printf(b"[rust] panic\n\0".as_ptr());
            }
        }
        abort()
    }
}

unsafe fn player() -> &'static mut Player {
    (*addr_of_mut!(PLAYER)).as_mut().expect("lm_player_init first")
}

unsafe fn arena_ref() -> &'static Arena<'static> {
    (*addr_of!(ARENA)).as_ref().expect("lm_player_init first")
}

unsafe fn arena_mut() -> &'static mut Arena<'static> {
    (*addr_of_mut!(ARENA)).as_mut().expect("lm_player_init first")
}

/// Initialize (or re-initialize) the player state. `default_led_count` is
/// the code-book fallback until set_led_count / start_mapping override it.
#[no_mangle]
pub extern "C" fn lm_player_init(default_led_count: u32) {
    unsafe {
        #[cfg(feature = "host_store")]
        if FX_STORE_LEDS == 0 {
            let mem = addr_of_mut!(HOST_STORE) as *mut u8;
            lm_led_store_bind(mem, led_store_bytes(FX_TOPO_CAP), FX_TOPO_CAP as u32);
        }
        *addr_of_mut!(MAP_META) = None;
        *addr_of_mut!(GEOM) = None;
        TOPO_DIGEST = None;
        *addr_of_mut!(FILES_ONLY) = false;
        *addr_of_mut!(FILES_META) = None;
        #[cfg(feature = "host_store")]
        {
            *addr_of_mut!(HOST_FILE_LEN) = [None, None];
        }
        groups_forget();
        gm::reset();
        FX_TOPO_READY = false;
        FX_UV_READY = false;
        FX_ROOM_READY = false;
        for e in topo_store().iter_mut() {
            *e = FxLedTopo::NONE;
        }
        *addr_of_mut!(ARENA) = Some(Arena::new(&mut *addr_of_mut!(ARENA_MEM)));
        let mut p = Player::new("esp32c6-player", default_led_count.max(1));
        // The render buffer (FX_TOPO_CAP == LM_MAX_LEDS) is shared by every
        // output channel, so it's the cap on the SUM of the channel counts; each
        // channel alone is capped at LM_MAX_LEDS_PER_CHANNEL (both at the cap
        // still clock out in parallel).
        p.set_output_caps(ledmapper_player::HW_CHANNELS as u32, FX_TOPO_CAP as u32);
        p.set_channel_cap(FX_MAX_LEDS_PER_CHANNEL as u32);
        // Boot-time sizing (lm_set_led_limits) narrows these to the store.
        p.set_features(FEATURES, ledmapper_fx_vm::FORMAT_VERSION as u32);
        (*addr_of_mut!(PLAYER)).set(p);
    }
}

/// The boot-time LED sizing: this boot's per-LED buffers hold `capacity` LEDs
/// (summed across channels; the persisted counts it was sized from), and the
/// heap can buffer at most `max_leds` (board.max_leds: the largest total whose
/// boot allocation still leaves the safe heap floor). A count change within
/// `max_leds` but past `capacity` is accepted, persisted and answered
/// `reboot_required`; past `max_leds` it is refused. Call after
/// [`lm_player_init`].
///
/// # Safety
/// Single firmware thread; the player must be initialized.
#[no_mangle]
pub unsafe extern "C" fn lm_set_led_limits(capacity: u32, max_leds: u32) {
    let p = player();
    p.set_output_caps(ledmapper_player::HW_CHANNELS as u32, max_leds.min(FX_TOPO_CAP as u32));
    p.set_led_capacity(capacity);
}

/// The longest channel this boot's transmit buffer sends in parallel with the other
/// (main.cpp, ws2812_parallel_leds; 0 = no limit): two channels past it ask for a reboot.
#[no_mangle]
pub unsafe extern "C" fn lm_set_led_parallel(leds: u32) {
    player().set_led_parallel(leds);
}

/// Read + clear the player's reboot request: a count change outgrew this boot's
/// LED buffers (its config is persisted); restart once the reply is out.
///
/// # Safety
/// Single firmware thread; the player must be initialized.
#[no_mangle]
pub unsafe extern "C" fn lm_take_reboot_request() -> bool {
    player().take_reboot_request()
}

/// Set the player's hardware identity (MAC + current display name) echoed in
/// every `welcome`. Call once after [`lm_player_init`], from the firmware that
/// owns the factory-MAC read and the persisted name.
///
/// # Safety
/// `mac`/`name` point to `mac_len`/`name_len` readable UTF-8 bytes.
#[no_mangle]
pub unsafe extern "C" fn lm_player_set_identity(
    mac: *const u8,
    mac_len: usize,
    name: *const u8,
    name_len: usize,
) {
    let mac_s = if mac.is_null() {
        ""
    } else {
        core::str::from_utf8(core::slice::from_raw_parts(mac, mac_len)).unwrap_or("")
    };
    let name_s = if name.is_null() {
        ""
    } else {
        core::str::from_utf8(core::slice::from_raw_parts(name, name_len)).unwrap_or("")
    };
    player().set_identity(mac_s, name_s);
}

/// Set the firmware build info (git commit + dirty flag + release version) echoed
/// in every `welcome`. `commit` is the full git hash as UTF-8 bytes; `dirty` is
/// true when the working tree had uncommitted changes at build time; `version` is
/// the release version from the nearest `firmware-v*` tag as UTF-8 bytes. Call
/// once after `lm_player_init` (the firmware owns the stamped `build_info.h`).
///
/// # Safety
/// `commit` must point to `commit_len` readable bytes (or be null); `version`
/// must point to `version_len` readable bytes (or be null).
#[no_mangle]
pub unsafe extern "C" fn lm_player_set_build_info(
    commit: *const u8,
    commit_len: usize,
    dirty: bool,
    version: *const u8,
    version_len: usize,
) {
    let commit_s = if commit.is_null() {
        ""
    } else {
        core::str::from_utf8(core::slice::from_raw_parts(commit, commit_len)).unwrap_or("")
    };
    let version_s = if version.is_null() {
        ""
    } else {
        core::str::from_utf8(core::slice::from_raw_parts(version, version_len)).unwrap_or("")
    };
    player().set_build_info(commit_s, dirty, version_s);
}

/// Why the device last restarted (proto LastReset), echoed in every welcome with the
/// uptime. Call once after `lm_player_init` (main.cpp maps esp_reset_reason()).
///
/// # Safety
/// Call from the firmware's single player context, like the other setters.
#[no_mangle]
pub unsafe extern "C" fn lm_player_set_last_reset(reason: u32) {
    player().set_last_reset(reason);
}

/// A feature only the firmware knows at run time, served after the static ones in
/// welcome.features and the agent manifest (the flash: "flash_<jedec>_suspend_on|off", PR-41).
///
/// # Safety
/// `f` must point to `len` readable bytes; after `lm_player_init`.
#[no_mangle]
pub unsafe extern "C" fn lm_player_set_extra_feature(f: *const u8, len: usize) {
    let s = core::str::from_utf8(core::slice::from_raw_parts(f, len)).unwrap_or("");
    player().set_extra_feature(s);
}

/// This start left saved settings off (safe_start.cpp): `msg` is an encoded SafeStart, served
/// in every welcome.
///
/// # Safety
/// `msg` must point to `len` bytes that stay readable for good; after `lm_player_init`.
#[no_mangle]
pub unsafe extern "C" fn lm_player_set_safe_start(msg: *const u8, len: usize) {
    player().set_safe_start(core::slice::from_raw_parts(msg, len));
}

/// The per-device TLS identity as the firmware last published it (lm_set_tls_info):
/// "generating" | "ready" ("" = never published) + the cert pin.
struct TlsIdentity {
    state: [u8; 16],
    state_len: usize,
    sha: [u8; 64],
    sha_len: usize,
    persisted: bool,
}
static mut TLS_ID: TlsIdentity =
    TlsIdentity { state: [0; 16], state_len: 0, sha: [0; 64], sha_len: 0, persisted: false };

unsafe fn tls_state() -> &'static str {
    let t = &*addr_of!(TLS_ID);
    core::str::from_utf8(&t.state[..t.state_len]).unwrap_or("")
}

unsafe fn tls_sha() -> &'static str {
    let t = &*addr_of!(TLS_ID);
    core::str::from_utf8(&t.sha[..t.sha_len]).unwrap_or("")
}

/// Publish the per-device TLS identity's state ("generating" | "ready"), its cert
/// SHA-256 (lowercase hex, "" while generating) and whether it is persisted. Read
/// by get_tls_info, the agent manifest (tls.state / tls.persisted) and the mDNS
/// TXT `tls` key. Over-long arguments are truncated to the field caps.
///
/// # Safety
/// `state`/`sha` point to `state_len`/`sha_len` readable bytes (or are null).
#[no_mangle]
pub unsafe extern "C" fn lm_set_tls_info(
    state: *const u8,
    state_len: usize,
    sha: *const u8,
    sha_len: usize,
    persisted: bool,
) {
    let t = &mut *addr_of_mut!(TLS_ID);
    let st = str_arg(state, state_len).as_bytes();
    t.state_len = st.len().min(t.state.len());
    t.state[..t.state_len].copy_from_slice(&st[..t.state_len]);
    let sh = str_arg(sha, sha_len).as_bytes();
    t.sha_len = sh.len().min(t.sha.len());
    t.sha[..t.sha_len].copy_from_slice(&sh[..t.sha_len]);
    t.persisted = persisted;
}

/// littlefs usage as main.cpp last measured it (fs_usage_refresh, after each write and off
/// the render path): used, total and the space it keeps free for a map replacement.
/// total 0 = never measured. Written by the firmware task that measured it, read by
/// get_storage: three independent words, a torn read is at worst one write stale.
static FS_USAGE: [core::sync::atomic::AtomicU32; 3] = [
    core::sync::atomic::AtomicU32::new(0),
    core::sync::atomic::AtomicU32::new(0),
    core::sync::atomic::AtomicU32::new(0),
];

/// The storage didn't mount at boot and was left untouched (fs_mount.h): saves are refused.
static STORAGE_LOST: core::sync::atomic::AtomicBool = core::sync::atomic::AtomicBool::new(false);
/// The user asked for a lost storage to be cleared; main.cpp takes it after the reply.
static STORAGE_RESET: core::sync::atomic::AtomicBool = core::sync::atomic::AtomicBool::new(false);

#[no_mangle]
pub extern "C" fn lm_set_storage_lost(lost: bool) {
    STORAGE_LOST.store(lost, core::sync::atomic::Ordering::Relaxed);
}

/// True once per accepted reset_storage.
#[no_mangle]
pub extern "C" fn lm_take_storage_reset() -> bool {
    STORAGE_RESET.swap(false, core::sync::atomic::Ordering::Relaxed)
}

fn storage_unavailable() -> pb::ServerMessage {
    fx_error("storage_unavailable", "the lamp's storage can't be read, so nothing can be saved until it is reset")
}

/// The "storage_unavailable" error, encoded into `out` (a map upload main.cpp can't stage).
#[no_mangle]
pub unsafe extern "C" fn lm_storage_unavailable_reply(out: *mut u8, cap: usize) -> i32 {
    encode_reply(&storage_unavailable(), out, cap)
}

/// Arms that exist to be kept: accepting one without a storage would only seem to work.
/// (Effects still play; keypoints, stored effects, schedules and loops answer for themselves.)
fn needs_storage(arm: Option<u32>) -> bool {
    matches!(
        arm,
        Some(ARM_SUBMIT_MAP | ARM_SUBMIT_TOPOLOGY | ARM_SUBMIT_GROUPS | ARM_SUBMIT_MODULE | ARM_SUBMIT_DRIVER)
    )
}

/// Publish littlefs usage (bytes): what is in use, the filesystem's size, and the space
/// kept free for replacing the map (a saved effect or keypoint is refused before it).
#[no_mangle]
pub extern "C" fn lm_set_fs_usage(used: u32, total: u32, reserve: u32) {
    FS_USAGE[0].store(used, core::sync::atomic::Ordering::Relaxed);
    FS_USAGE[1].store(total, core::sync::atomic::Ordering::Relaxed);
    FS_USAGE[2].store(reserve, core::sync::atomic::Ordering::Relaxed);
}

/// The device's mDNS service: `<name>._splanc._tcp.local` on the wss/HTTPS port,
/// host `splanc-<mac tail>.local` (and the name as a host, `name_label`), TXT id/name/fw/path (+ `tls` = the TLS
/// identity's state, once published) — from the player's live identity, so a
/// rename is advertised on the next reply.
unsafe fn with_mdns_service<R>(ip: [u8; 4], f: impl FnOnce(&ledmapper_mdns::Service) -> R) -> R {
    with_mdns_service_named(ip, player().device_name(), f)
}

/// [`with_mdns_service`] under the display name `name` (a goodbye's old name).
unsafe fn with_mdns_service_named<R>(ip: [u8; 4], name: &str, f: impl FnOnce(&ledmapper_mdns::Service) -> R) -> R {
    let p = player();
    let mut hb = [0u8; 13];
    let host = ledmapper_mdns::host_label(p.mac(), &mut hb);
    let mut ab = [0u8; 63];
    let alias = ledmapper_mdns::name_label(name, &mut ab);
    let tls = tls_state();
    let txt = [
        ("id", p.mac()),
        ("name", name),
        ("fw", p.fw_version()),
        ("path", "/.well-known/splanc.json"),
        ("tls", tls),
    ];
    let txt: &[(&str, &str)] = if tls.is_empty() { &txt[..4] } else { &txt };
    let svc = ledmapper_mdns::Service { host, instance: name, alias, port: 443, ip, txt };
    f(&svc)
}

/// Answer one mDNS datagram received on UDP:5353 from `src_port`. Writes the reply
/// DNS message into `out` and returns its length (0 = nothing to answer, -2 = too
/// small); `*unicast` is set when the reply goes back to the querier's address and
/// port instead of 224.0.0.251:5353. `ip` is our IPv4 address (4 bytes).
///
/// # Safety
/// `query`/`ip`/`out`/`unicast` point to readable/writable memory of the stated sizes.
#[no_mangle]
pub unsafe extern "C" fn lm_mdns_respond(
    query: *const u8,
    qlen: usize,
    src_port: u16,
    ip: *const u8,
    out: *mut u8,
    cap: usize,
    unicast: *mut bool,
) -> i32 {
    if query.is_null() || ip.is_null() || out.is_null() || unicast.is_null() {
        return -1;
    }
    let q = core::slice::from_raw_parts(query, qlen);
    let ip = [*ip, *ip.add(1), *ip.add(2), *ip.add(3)];
    let o = core::slice::from_raw_parts_mut(out, cap);
    match with_mdns_service(ip, |s| ledmapper_mdns::respond(q, src_port, s, o)) {
        Some(r) => {
            *unicast = r.dest == ledmapper_mdns::Dest::Unicast;
            r.len as i32
        }
        None => 0,
    }
}

/// An unsolicited mDNS announcement of every record (for 224.0.0.251:5353): the
/// DNS message into `out`; returns its length or -2 when it doesn't fit.
///
/// # Safety
/// `ip` points to 4 readable bytes, `out` to `cap` writable bytes.
#[no_mangle]
pub unsafe extern "C" fn lm_mdns_announce(ip: *const u8, out: *mut u8, cap: usize) -> i32 {
    if ip.is_null() || out.is_null() {
        return -1;
    }
    let ip = [*ip, *ip.add(1), *ip.add(2), *ip.add(3)];
    let o = core::slice::from_raw_parts_mut(out, cap);
    match with_mdns_service(ip, |s| ledmapper_mdns::announce(s, o)) {
        Some(n) => {
            let a = &mut *addr_of_mut!(MDNS_ANNOUNCED);
            let name = player().device_name().as_bytes();
            a.len = name.len().min(a.name.len());
            a.name[..a.len].copy_from_slice(&name[..a.len]);
            n as i32
        }
        None => -2,
    }
}

/// The display name the last announcement carried (lm_mdns_announce): what browsers
/// have cached, so a rename knows which names to withdraw (lm_mdns_goodbye). Only an
/// announcement sets it, not a reply: a query answered between a rename and its
/// goodbye must not make the old name look already withdrawn.
struct MdnsAnnounced {
    name: [u8; 64],
    len: usize,
}
static mut MDNS_ANNOUNCED: MdnsAnnounced = MdnsAnnounced { name: [0; 64], len: 0 };

/// After a rename: a goodbye (TTL 0) for the service under the name last announced,
/// for 224.0.0.251:5353, so browsers drop the old name now instead of in up to 75
/// minutes. Returns its length, 0 when there is nothing to withdraw (never announced,
/// or the name is unchanged since), or -2 when it doesn't fit. Follow it with
/// lm_mdns_announce.
///
/// # Safety
/// `ip` points to 4 readable bytes, `out` to `cap` writable bytes.
#[no_mangle]
pub unsafe extern "C" fn lm_mdns_goodbye(ip: *const u8, out: *mut u8, cap: usize) -> i32 {
    if ip.is_null() || out.is_null() {
        return -1;
    }
    let a = &*addr_of!(MDNS_ANNOUNCED);
    let old = core::str::from_utf8(&a.name[..a.len]).unwrap_or("");
    if old.is_empty() || old == player().device_name() {
        return 0;
    }
    let ip = [*ip, *ip.add(1), *ip.add(2), *ip.add(3)];
    let o = core::slice::from_raw_parts_mut(out, cap);
    match with_mdns_service_named(ip, old, |s| ledmapper_mdns::goodbye(s, o)) {
        Some(n) => n as i32,
        None => -2,
    }
}

/// A C (ptr, len) UTF-8 argument as &str ("" when null / not UTF-8).
unsafe fn str_arg<'a>(p: *const u8, len: usize) -> &'a str {
    if p.is_null() {
        ""
    } else {
        core::str::from_utf8(core::slice::from_raw_parts(p, len)).unwrap_or("")
    }
}

/// Render the agent discovery manifest (`GET /.well-known/splanc.json`) into
/// `out`; returns its length, or -2 when it doesn't fit. `cert_sha256` is the
/// TLS certificate's SHA-256 (hex) for the bridge to pin; `bundle_url` /
/// `bundle_sha256` are the build's agent-bundle stamps (empty = derive the URL
/// for a release build / no hash). Device + firmware fields come from the
/// player (they mirror the welcome).
///
/// # Safety
/// `out` points to `cap` writable bytes; each string argument to its length in
/// readable bytes (or is null).
#[no_mangle]
pub unsafe extern "C" fn lm_agent_manifest(
    out: *mut u8,
    cap: usize,
    cert_sha256: *const u8,
    cert_len: usize,
    bundle_url: *const u8,
    url_len: usize,
    bundle_sha256: *const u8,
    sha_len: usize,
) -> i32 {
    if out.is_null() {
        return -1;
    }
    let x = ledmapper_player::ManifestExtras {
        tls_cert_sha256: str_arg(cert_sha256, cert_len),
        tls_state: tls_state(),
        tls_persisted: (*addr_of!(TLS_ID)).persisted,
        bundle_url: str_arg(bundle_url, url_len),
        bundle_sha256: str_arg(bundle_sha256, sha_len),
    };
    match player().agent_manifest(core::slice::from_raw_parts_mut(out, cap), &x) {
        Some(n) => n as i32,
        None => -2,
    }
}

/// Copy the player's CURRENT display name into `out` (cap bytes); returns the
/// length written, or -2 when it doesn't fit. The firmware polls this after each
/// `lm_player_handle` so a `set_device_name` can be persisted + reflected to the
/// BLE advertisement.
///
/// # Safety
/// `out` must point to `cap` writable bytes.
#[no_mangle]
pub unsafe extern "C" fn lm_device_name(out: *mut u8, cap: usize) -> i32 {
    let name = player().device_name().as_bytes();
    if name.len() > cap {
        return -2;
    }
    if !out.is_null() && !name.is_empty() {
        core::ptr::copy_nonoverlapping(name.as_ptr(), out, name.len());
    }
    name.len() as i32
}

/// Generation counter for the active color-correction profile, bumped on every
/// `set_color_correction`. The firmware polls this after each `lm_player_handle`
/// (like `lm_device_name`) to notice a change and regenerate + re-persist the
/// per-channel flash LUTs.
///
/// # Safety
/// The global player must have been initialized by [`lm_player_init`] and
/// this must not be called reentrantly (single firmware thread).
#[no_mangle]
pub unsafe extern "C" fn lm_color_correction_gen() -> u32 {
    player().color_correction_gen()
}

/// Copy the active color-correction profile into `out` as six `f32`:
/// `gamma[0..3]` then `luminance[0..3]` (channel order R, G, B). Returns 0 on
/// success, -1 if `out` is null. The firmware builds the LUTs from these.
///
/// # Safety
/// `out` must point to at least six writable `f32`.
#[no_mangle]
pub unsafe extern "C" fn lm_color_correction_params(out: *mut f32) -> i32 {
    if out.is_null() {
        return -1;
    }
    let (gamma, luminance) = player().color_correction();
    let vals = [
        gamma[0], gamma[1], gamma[2], luminance[0], luminance[1], luminance[2],
    ];
    core::ptr::copy_nonoverlapping(vals.as_ptr(), out, vals.len());
    0
}

/// Whether the latest color-correction update should be committed to flash
/// (returns 1) or applied from RAM only (0, live preview). The firmware reads
/// this alongside `lm_color_correction_params` when the generation changes.
///
/// # Safety
/// The global player must have been initialized by [`lm_player_init`] and
/// this must not be called reentrantly (single firmware thread).
#[no_mangle]
pub unsafe extern "C" fn lm_color_correction_commit() -> i32 {
    if player().color_correction_commit() {
        1
    } else {
        0
    }
}

/// Generation counter for the global output brightness, bumped on every
/// `set_brightness`. The firmware polls this after each `lm_player_handle` (like
/// `lm_color_correction_gen`) to notice a change and re-apply the scale.
///
/// # Safety
/// The global player must have been initialized by [`lm_player_init`] and
/// this must not be called reentrantly (single firmware thread).
#[no_mangle]
pub unsafe extern "C" fn lm_brightness_gen() -> u32 {
    player().output_brightness_gen()
}

/// The active global output brightness as an 8-bit scale (0..=255, where 255 is
/// unattenuated) — the form FastLED's `nscale8` wants. The firmware multiplies
/// every rendered LED by this just before the strip write.
///
/// # Safety
/// The global player must have been initialized by [`lm_player_init`] and
/// this must not be called reentrantly (single firmware thread).
#[no_mangle]
pub unsafe extern "C" fn lm_brightness_u8() -> u8 {
    // Round 0.0..=1.0 to 0..=255; clamp defends against any out-of-range value
    // that slipped past the core's clamp.
    let b = player().output_brightness().clamp(0.0, 1.0);
    (b * 255.0 + 0.5) as u8
}

/// The brightness stored before the restart (0: none), at boot before the first frame and
/// before a kiosk's own. False: nothing usable stored; the output brightness stays as it is.
///
/// # Safety
/// As [`lm_brightness_gen`].
#[no_mangle]
pub unsafe extern "C" fn lm_brightness_restore(stored: u8) -> bool {
    player().restore_brightness(stored)
}

/// The brightness to store now (1..=255), 0 = nothing to do. It stays due until
/// [`lm_brightness_stored`]. A few compares: every loop pass.
///
/// # Safety
/// The task that handles messages.
#[no_mangle]
pub unsafe extern "C" fn lm_brightness_due(now_ms: i64) -> u8 {
    player().kept_brightness.due(now_ms).unwrap_or(0)
}

/// `v` is stored (or on its way to the flash).
///
/// # Safety
/// As [`lm_brightness_due`].
#[no_mangle]
pub unsafe extern "C" fn lm_brightness_stored(v: u8) {
    player().kept_brightness.wrote(v);
}

/// Seed a hardware channel's config at boot with the GPIO the firmware actually
/// initialized and its wire color order (a NUL-free name like "GRB"; an unknown
/// or null name falls back to the WS2812B default). Call once per wired channel
/// after [`lm_player_init`], BEFORE any client can `set_hardware_config`, so the
/// first `welcome` echoes the real hardware.
///
/// # Safety
/// `order` points to `order_len` readable UTF-8 bytes (or is null).
#[no_mangle]
pub unsafe extern "C" fn lm_hw_seed(channel: u32, gpio: i32, order: *const u8, order_len: usize) {
    let name = if order.is_null() {
        ""
    } else {
        core::str::from_utf8(core::slice::from_raw_parts(order, order_len)).unwrap_or("")
    };
    let idx = ledmapper_player::color_order_index(name).unwrap_or(ledmapper_player::DEFAULT_COLOR_ORDER);
    player().set_hw_defaults(channel as usize, gpio, idx);
}

/// Seed hardware channel `channel`'s LED count at boot from the value the
/// firmware persisted (0 = not set). Call after [`lm_player_init`], BEFORE any
/// client connects, like [`lm_hw_seed`].
///
/// # Safety
/// The global player must have been initialized by [`lm_player_init`] and
/// this must not be called reentrantly (single firmware thread).
#[no_mangle]
pub unsafe extern "C" fn lm_led_count_seed(channel: u32, led_count: u32) {
    player().seed_led_count(channel as usize, led_count);
}

/// GPIOs another output owns (the enabled Ethernet's pins, netout_busy_pins),
/// which `set_hardware_config` then refuses as LED data pins. Replaces the
/// previous set; `n == 0` clears it.
#[no_mangle]
pub unsafe extern "C" fn lm_set_reserved_gpios(pins: *const i32, n: usize) {
    let pins: &[i32] = if pins.is_null() || n == 0 { &[] } else { core::slice::from_raw_parts(pins, n) };
    player().set_reserved_gpios(pins);
}

/// GPIOs that carry the radio link, USB or the flash (never_pins.h): `set_hardware_config`
/// refuses them as LED data pins, whatever the board descriptor lists. `pins` must live as
/// long as the program.
#[no_mangle]
pub unsafe extern "C" fn lm_set_never_gpios(pins: *const i32, n: usize) {
    let pins: &'static [i32] = if pins.is_null() || n == 0 { &[] } else { core::slice::from_raw_parts(pins, n) };
    player().set_never_gpios(pins);
}

/// Install this board's static capability descriptor: `data` is a serialized
/// `BoardCapabilities` (the board textproto compiled to a binaryproto at build
/// time and embedded in the image). Kept encoded and echoed in
/// `hardware_config_state` so the app builds its pin picker / LED-type list from
/// what this board supports. Call once after [`lm_player_init`]. A null, empty,
/// or malformed blob is ignored (the app just falls back to its built-in
/// catalog), so a board that ships no descriptor still works.
///
/// # Safety
/// `data` points to `len` readable bytes (or is null) that stay valid and
/// unchanged for the rest of the program (the image-embedded array).
#[no_mangle]
pub unsafe extern "C" fn lm_set_board_caps(data: *const u8, len: usize) {
    if data.is_null() || len == 0 {
        return;
    }
    // Kept encoded (never decoded into the ~4 KiB struct); the player splices
    // it into hardware_config_state replies.
    let _ = player().set_board_caps(core::slice::from_raw_parts(data, len));
}

/// Generation counter for the hardware config, bumped on every
/// `set_hardware_config`. The firmware polls this after each `lm_player_handle`
/// (like `lm_color_correction_gen`) to persist the config to NVS and re-apply it
/// to the RMT driver.
///
/// # Safety
/// The global player must have been initialized by [`lm_player_init`] and
/// this must not be called reentrantly (single firmware thread).
#[no_mangle]
pub unsafe extern "C" fn lm_hw_config_gen() -> u32 {
    player().hw_config_gen()
}

/// Whether the latest `set_hardware_config` should be committed to flash
/// (returns 1) or applied from RAM only (0) — the color-order test previews.
///
/// # Safety
/// The global player must have been initialized by [`lm_player_init`] and
/// this must not be called reentrantly (single firmware thread).
#[no_mangle]
pub unsafe extern "C" fn lm_hw_config_commit() -> i32 {
    player().hw_config_commit() as i32
}

/// The GPIO configured for hardware channel `channel`, or -1 if the channel is
/// out of range or unseeded. The firmware persists this to NVS on a config change.
///
/// # Safety
/// The global player must have been initialized by [`lm_player_init`] and
/// this must not be called reentrantly (single firmware thread).
#[no_mangle]
pub unsafe extern "C" fn lm_hw_gpio(channel: u32) -> i32 {
    player().hw_gpio(channel as usize).unwrap_or(-1)
}

/// Write hardware channel `channel`'s wire color-order SOURCE permutation into
/// `out` as three bytes: `out[i]` is the logical channel (R=0, G=1, B=2) that
/// wire byte `i` carries. The RMT driver applies this on every strip write.
/// Returns 0 on success, -1 if `out` is null.
///
/// # Safety
/// `out` must point to at least three writable bytes.
#[no_mangle]
pub unsafe extern "C" fn lm_hw_color_order_perm(channel: u32, out: *mut u8) -> i32 {
    if out.is_null() {
        return -1;
    }
    let perm = player().hw_color_order_perm(channel as usize);
    core::ptr::copy_nonoverlapping(perm.as_ptr(), out, perm.len());
    0
}

/// Copy hardware channel `channel`'s wire color-order NAME (e.g. "GRB") into
/// `out` (cap bytes); returns the length written, or -2 when it doesn't fit. The
/// firmware persists this to NVS on a config change.
///
/// # Safety
/// `out` must point to `cap` writable bytes.
#[no_mangle]
pub unsafe extern "C" fn lm_hw_color_order_name(channel: u32, out: *mut u8, cap: usize) -> i32 {
    let name = player().hw_color_order_name(channel as usize).as_bytes();
    if name.len() > cap {
        return -2;
    }
    if !out.is_null() && !name.is_empty() {
        core::ptr::copy_nonoverlapping(name.as_ptr(), out, name.len());
    }
    name.len() as i32
}

fn encode_reply(reply: &pb::ServerMessage, out: *mut u8, out_cap: usize) -> i32 {
    // Encoded straight into the caller's tx (no staging copy on this stack).
    let out = unsafe { core::slice::from_raw_parts_mut(out, out_cap) };
    match unsafe { player() }.encode_reply(reply, out) {
        Some(n) => n as i32,
        None => -2, // reply exceeds out_cap — a firmware bug, not remote input
    }
}

/// Handle one received protocol frame; writes the reply frame (if any) to
/// `out`. Returns the reply length, 0 for fire-and-forget arms (no reply),
/// -1 for bad arguments, -2 if `out_cap` is too small.
///
/// # Safety
/// `data` must point to `len` readable bytes; `out` to `out_cap` writable.
/// Set while [`lm_player_replay`] dispatches a stored frame.
static mut REPLAYING: bool = false;

/// [`lm_player_handle`] for a frame replayed from flash (the boot effect, a power-on or
/// kiosk snapshot), not received: a submit_effect{hold} there is what loopTask persisted
/// for a held deck-A load (fx_hold, D-680), and it loads like any stored upload instead
/// of being refused as a hold that reached the wrong path.
///
/// # Safety
/// As [`lm_player_handle`].
#[no_mangle]
pub unsafe extern "C" fn lm_player_replay(
    data: *const u8,
    len: usize,
    now_ms: i64,
    out: *mut u8,
    out_cap: usize,
) -> i32 {
    REPLAYING = true;
    let n = lm_player_handle(data, len, now_ms, now_ms, out, out_cap);
    REPLAYING = false;
    n
}

#[no_mangle]
pub unsafe extern "C" fn lm_player_handle(
    data: *const u8,
    len: usize,
    recv_ms: i64,
    send_ms: i64,
    out: *mut u8,
    out_cap: usize,
) -> i32 {
    if data.is_null() || out.is_null() || len == 0 {
        return -1;
    }
    AUX_NOW_MS = recv_ms as u32;
    let frame = core::slice::from_raw_parts(data, len);
    // (A stored file's replay was checked when it came.)
    if !REPLAYING && one_arm::one_arm(frame).is_none() {
        return encode_reply(&fx_error("bad_message", "not one message"), out, out_cap);
    }
    note_live_control(frame, recv_ms);
    loop_ffi::note_frame(frame);
    scene_ffi::note_frame(frame);
    kiosk_ffi::note_frame(frame, recv_ms);
    // A control change scheduled on the shared time base (apply_at_ms) waits in
    // SCHED for its frame boundary; the reply goes now.
    if let Some(n) = sched_intercept(frame, recv_ms, out, out_cap) {
        // A timed choice counts when it arrived (the user's order), not when it applies.
        note_user_choice(frame, n >= 0);
        // An untimed start of a held load ("fx_hold"): loaded now, before the reply goes.
        if core::mem::take(&mut *addr_of_mut!(HELD_LOAD_NOW)) {
            if let Some(s) = (*addr_of_mut!(STAGED)).take() {
                let (deck_was, store_was) = (FX_LAST_DECK, effect_store::LAST_WAS_STORE);
                kiosk_ffi::set_loading_scratch(s.scratch);
                let ok = matches!(
                    handle_submit_effect(core::slice::from_raw_parts(s.frame, s.len)).r#msg,
                    Some(pb::ServerMessage_::Msg::ResultReady(_))
                );
                FX_LAST_DECK = deck_was;
                effect_store::LAST_WAS_STORE = store_was;
                held_done(s, ok);
            }
        }
        return n;
    }
    let reply = match envelope_arm(frame) {
        arm if needs_storage(arm) && STORAGE_LOST.load(core::sync::atomic::Ordering::Relaxed) => storage_unavailable(),
        Some(ARM_SUBMIT_MAP) => {
            let r = handle_map_upload(frame, frame.len());
            #[cfg(feature = "host_store")]
            host_files_after_upload(ARM_SUBMIT_MAP, frame, &r);
            r
        }
        Some(ARM_SUBMIT_TOPOLOGY) => {
            let r = handle_topology_upload(frame, |r: &mut &[u8]| *r = frame, frame.len());
            #[cfg(feature = "host_store")]
            host_files_after_upload(ARM_SUBMIT_TOPOLOGY, frame, &r);
            r
        }
        // LED groups: checked in place (never decoded into a struct), persisted by main.cpp.
        Some(ARM_SUBMIT_GROUPS) => handle_submit_groups(frame),
        // A group module (feature "fx_link"): checked, bound to the loaded decks whose core
        // it was built for, kept (main.cpp persists it after the reply).
        Some(ARM_SUBMIT_MODULE) => gm::handle_submit_module(frame),
        // Dump the stored map+topology (it lives in the arena, not the session
        // core) back out to the phone, one MappingBundle byte-window per call.
        // Encoded ZERO-COPY straight into `out` (never a fat by-value
        // StoredMapChunk), so it returns the reply length directly.
        Some(ARM_GET_STORED_MAP) => return handle_get_stored_map(frame, out, out_cap),
        // Effects arms: read in place (pbview — a full .fxb rides the frame, no
        // capacity profile), then loaded/selected/tuned on the VM.
        Some(ARM_SUBMIT_EFFECT) => handle_submit_effect(frame),
        Some(ARM_SET_EFFECT) => handle_set_effect(frame),
        Some(ARM_SET_UNIFORMS) => handle_set_uniforms(frame),
        // Encoded ZERO-COPY into `out`: the manifest is effect-sized (well past
        // the firmware profile's inline bytes cap), so it's spliced from the .fxb.
        Some(ARM_GET_EFFECT_UNIFORMS) => return handle_get_effect_uniforms(frame, out, out_cap),
        Some(ARM_LIST_EFFECTS) => handle_list_effects(),
        // The effect store (effect_store.rs): records on littlefs via the C++ hooks,
        // the list encoded zero-copy into `out`. main.cpp loads a stored effect
        // itself (lm_fxs_load); one reaching here wasn't found.
        Some(effect_store::ARM_LIST_STORED_EFFECTS) => return effect_store::handle_list(out, out_cap),
        Some(effect_store::ARM_LOAD_STORED_EFFECT) => effect_store::handle_load_unstaged(frame),
        Some(effect_store::ARM_DELETE_STORED_EFFECT) => return effect_store::handle_delete(frame, out, out_cap),
        // The per-device TLS identity's state + pin (set by the firmware through
        // lm_set_tls_info): answers over BLE too, before wss is reachable.
        Some(ARM_GET_TLS_INFO) => handle_get_tls_info(),
        // How full littlefs is, as main.cpp last measured it (lm_set_fs_usage).
        Some(ARM_GET_STORAGE) => handle_get_storage(),
        Some(ARM_RESET_STORAGE) => handle_reset_storage(),
        // Framerate autoscaler override (FUG-82): pin / unpin / hold the target.
        Some(ARM_SET_FPS) => handle_set_fps(frame),
        // The motion sensor's snapshot (sensor_ffi.rs), zero-copy into `out`;
        // calibrate posts to the sensor task's mailbox and replies the same.
        Some(ARM_GET_SENSORS) => return sensor_ffi::handle_get_sensors(out, out_cap),
        Some(ARM_CALIBRATE_SENSORS) => return sensor_ffi::handle_calibrate_sensors(frame, out, out_cap),
        // Driver VM (FUG-107): scan the bus, load / remove the one driver, report it.
        Some(ARM_SCAN_I2C) => return driver_ffi::handle_scan_i2c(out, out_cap),
        Some(ARM_SUBMIT_DRIVER) => return driver_ffi::handle_submit_driver(frame, out, out_cap),
        Some(ARM_REMOVE_DRIVER) => return driver_ffi::handle_remove_driver(out, out_cap),
        Some(ARM_GET_DRIVER_STATE) => return driver_ffi::handle_get_driver_state(out, out_cap),
        Some(ARM_DRIVER_BLOB) => return driver_ffi::handle_driver_blob(frame, out, out_cap),
        // IMU extrinsic + the capture profile (sensor-core.md §7).
        Some(ARM_SET_SENSOR_MOUNT) => return sensor_ffi::handle_set_sensor_mount(frame, out, out_cap),
        Some(ARM_SET_CAPTURE_PROFILE) => return sensor_ffi::handle_set_capture_profile(frame, out, out_cap),
        Some(ARM_GET_CAPTURE_PROFILE) => return sensor_ffi::handle_get_capture_profile(out, out_cap),
        // Wi-Fi rejoin policy (wifi_ffi.rs): zero-copy replies into `out`.
        Some(ARM_SET_WIFI_POLICY) => return wifi_ffi::handle_set_wifi_policy(frame, out, out_cap),
        Some(ARM_GET_WIFI_POLICY) => return wifi_ffi::handle_get_wifi_policy(out, out_cap),
        // Kiosk mode (kiosk_ffi.rs): zero-copy replies into `out`.
        // Lamp power (power_ffi.rs): zero-copy power_state replies into `out`.
        Some(power_ffi::ARM_SET_POWER) => return power_ffi::handle_set_power(frame, recv_ms as u32, out, out_cap),
        Some(power_ffi::ARM_GET_POWER) => return power_ffi::handle_get_power(recv_ms as u32, out, out_cap),
        Some(power_ffi::ARM_SET_POWER_CONFIG) => {
            return power_ffi::handle_set_power_config(frame, recv_ms as u32, out, out_cap)
        }
        Some(kiosk_ffi::ARM_GET_KIOSK_STATUS) => return kiosk_ffi::handle_get(recv_ms as u32, out, out_cap),
        Some(kiosk_ffi::ARM_SET_KIOSK_CONFIG) => {
            return kiosk_ffi::handle_set_config(frame, recv_ms as u32, out, out_cap)
        }
        Some(kiosk_ffi::ARM_KIOSK_UNLOCK) => return kiosk_ffi::handle_unlock(frame, recv_ms as u32, out, out_cap),
        Some(kiosk_ffi::ARM_KIOSK_VISITOR_HELLO) => {
            return kiosk_ffi::handle_visitor_hello(frame, recv_ms as u32, out, out_cap)
        }
        // The wall clock (clock_ffi.rs): zero-copy clock_state replies into `out`.
        Some(clock_ffi::ARM_SET_WALL_CLOCK) => {
            return clock_ffi::handle_set_wall_clock(frame, recv_ms, out, out_cap)
        }
        Some(clock_ffi::ARM_GET_CLOCK) => return clock_ffi::handle_get_clock(recv_ms, out, out_cap),
        Some(clock_ffi::ARM_SET_CLOCK_CONFIG) => {
            return clock_ffi::handle_set_clock_config(frame, recv_ms, out, out_cap)
        }
        // Schedules: main.cpp answers them with the rules file (lm_sched_handle); here
        // only without a filesystem (host builds).
        Some(sched_ffi::ARM_SET_SCHEDULE | sched_ffi::ARM_DELETE_SCHEDULE | sched_ffi::ARM_GET_SCHEDULE) => {
            return sched_ffi::handle_unstaged(frame, out, out_cap)
        }
        // FX debugger: pause / step, and snapshots streamed zero-copy into `out`.
        Some(fxdbg::ARM_FX_DEBUG_CONTROL) => return fxdbg::handle_control(frame, recv_ms, out, out_cap),
        Some(fxdbg::ARM_GET_FX_SNAPSHOT) => return fxdbg::handle_snapshot(frame, recv_ms, out, out_cap),
        Some(fxdbg::ARM_DEBUG_FX_LED) => return fxdbg::handle_debug_led(frame, recv_ms, out, out_cap),
        // Uniform keypoints: stored per effect on littlefs (via the C++ hooks),
        // replies encoded zero-copy into `out`; blend runs on the deck's VM.
        Some(ARM_SAVE_KEYPOINT) => return handle_save_keypoint(frame, out, out_cap),
        Some(ARM_DELETE_KEYPOINT) => return handle_delete_keypoint(frame, out, out_cap),
        Some(ARM_LIST_KEYPOINTS) => return handle_list_keypoints(frame, out, out_cap),
        Some(ARM_GET_KEYPOINT) => return handle_get_keypoint(frame, out, out_cap),
        Some(ARM_BLEND_KEYPOINTS) => handle_blend_keypoints(frame),
        // Perf-monitoring arms: configure the instrumentation tier / push
        // cadence, or drain the ring into a rolled-up PerfReport.
        Some(ARM_SET_PERF) => handle_set_perf(frame),
        Some(ARM_GET_PERF_REPORT) => handle_get_perf_report(),
        // Debug/bench: toggle the on-device JIT (FUG-125). Fire-and-forget; takes
        // effect on the next lm_fx_load, so the HITL fx_bench re-submits after.
        Some(ARM_SET_JIT) => {
            handle_set_jit(frame);
            return 0;
        }
        // A topic value or this member's publication settings (mesh-messaging.md §5; no
        // reply): the pool's subscription entry, never published on from here.
        Some(ARM_SET_TOPIC) => {
            if let Some(CArm::SetTopic(m)) = client_arm(frame) {
                uniform_pool::set_topic(m.as_bytes());
            }
            return 0;
        }
        // A mesh catch-up's `shared state` (no reply).
        Some(ARM_SET_FX_STATE) => {
            handle_set_fx_state(frame);
            return 0;
        }
        // Video-texture frame: decode into the active effect's texture arena.
        // Fire-and-forget (no reply) so high frame rates aren't gated on a round
        // trip — a malformed/oversized frame is silently dropped.
        Some(ARM_SET_TEXTURE) => {
            let ack = handle_set_texture(frame, recv_ms, false).unwrap_or(None);
            LAST_TEXTURE_MS = Some(recv_ms);
            match ack {
                Some(reply) => reply,
                None => return 0,
            }
        }
        // Everything else is read IN PLACE from the frame (pbview): no
        // by-value ClientMessage on this stack, and no capacity truncation.
        _ => match player().handle_frame(frame, recv_ms, send_ms) {
            Some(reply) => reply,
            None => return 0,
        },
    };
    note_user_choice(frame, matches!(reply.r#msg, Some(pb::ServerMessage_::Msg::ResultReady(_) | pb::ServerMessage_::Msg::PlaybackState(_))));
    encode_reply(&reply, out, out_cap)
}

// -- live-control mailbox (docs/design/live-control.md "Applying live moves") --
// A seq'd, uncommitted set_uniforms (the live channel's moves) is not handled under
// the player lock: the network task stashes it here (latest value per deck+slot) and
// acks at once, and the render task applies what is waiting right before the next
// frame's update() — the earliest instant any path could have applied it. The network
// task never waits behind a whole render frame for the lock, so the ack (the client's
// pacing signal) and every message behind it go through at network speed.

/// Distinct (deck, slot) pairs that can wait for one frame; a move that would overflow
/// falls back to the locked path (which applies the waiting ones first).
const LIVE_SLOTS: usize = 16;

#[derive(Clone, Copy)]
struct LiveVal {
    deck: u8,
    slot: u16,
    n: u8,
    vals: [f32; 4],
}

struct LiveMailbox {
    e: [LiveVal; LIVE_SLOTS],
    len: usize,
}

impl LiveMailbox {
    const fn new() -> Self {
        LiveMailbox { e: [LiveVal { deck: 0, slot: 0, n: 0, vals: [0.0; 4] }; LIVE_SLOTS], len: 0 }
    }
    fn clear(&mut self) {
        self.len = 0;
    }
    fn find(&self, deck: u8, slot: u16) -> Option<usize> {
        self.e[..self.len].iter().position(|v| v.deck == deck && v.slot == slot)
    }
}

static mut LIVE_MAILBOX: LiveMailbox = LiveMailbox::new();

/// Network task: stash a live move for the next frame. A set_uniforms with a non-zero
/// `seq` and `commit: false` (the live channel) is taken — its values replace any older
/// ones for the same deck+slot, the ControlAck is armed (lm_take_control_ack) and its
/// seq returned. Anything else returns 0: dispatch it normally.
///
/// # Safety
/// `data` must point to `len` readable bytes; the caller serializes this with
/// [`lm_live_drain`] (a short critical section). Loop task only.
#[no_mangle]
pub unsafe extern "C" fn lm_live_post(data: *const u8, len: usize) -> u32 {
    if data.is_null() || len == 0 {
        return 0;
    }
    let frame = core::slice::from_raw_parts(data, len);
    let Some(CArm::SetUniforms(m)) = client_arm(frame) else {
        return 0;
    };
    // A scheduled move (apply_at_ms) takes the locked path, which queues it.
    if m.seq() == 0 || m.commit() != Some(false) || m.apply_at_ms().is_some() {
        return 0;
    }
    let d = deck_index(m.deck()) as u8;
    let mb = &mut *addr_of_mut!(LIVE_MAILBOX);
    // A value wider than 4 floats (a mat3/mat4 uniform) waits as consecutive
    // 4-slot chunks keyed (slot, slot+4, ...): applying them is exactly the
    // whole write, and an entry stays 4 floats.
    let chunks = |n: usize| n.div_ceil(4).max(1);
    // All or nothing: count the new keys first, so a move is never half-applied.
    let mut fresh = 0;
    for uv in m.values() {
        let n = uv.value().count();
        if n > osc::MAX_WIDTH || uv.slot() as usize + n > ledmapper_fx_vm::MAX_UNIFORM_SLOTS {
            return 0;
        }
        for k in 0..chunks(n) {
            if mb.find(d, (uv.slot() as usize + 4 * k) as u16).is_none() {
                fresh += 1;
            }
        }
    }
    if mb.len + fresh > LIVE_SLOTS {
        return 0;
    }
    for uv in m.values() {
        let mut all = [0.0f32; osc::MAX_WIDTH];
        let mut n = 0usize;
        for (dst, x) in all.iter_mut().zip(uv.value()) {
            *dst = x;
            n += 1;
        }
        if n == 0 {
            continue;
        }
        for k in 0..chunks(n) {
            let part = &all[4 * k..(4 * k + 4).min(n)];
            let mut v = LiveVal { deck: d, slot: (uv.slot() as usize + 4 * k) as u16, n: part.len() as u8, vals: [0.0; 4] };
            v.vals[..part.len()].copy_from_slice(part);
            match mb.find(d, v.slot) {
                Some(i) => mb.e[i] = v,
                None => {
                    mb.e[mb.len] = v;
                    mb.len += 1;
                }
            }
        }
    }
    LIVE_CONTROL = true;
    CONTROL_ACK_SEQ = m.seq();
    sched_ffi::note_live();
    m.seq()
}

/// Apply (and empty) the waiting live moves. Under the player lock.
unsafe fn live_apply() -> u32 {
    let mb = &mut *addr_of_mut!(LIVE_MAILBOX);
    let n = mb.len;
    for v in &mb.e[..n] {
        if let Some(p) = deck(v.deck as usize) {
            (*p).morph.cancel();
        }
        fx_set_uniform(v.deck as usize, v.slot as u32, &v.vals[..v.n as usize]);
    }
    mb.clear();
    n as u32
}

/// Render task, at a frame boundary before update(): apply the live moves that arrived
/// since the last frame. Returns the uniform writes.
///
/// # Safety
/// Under the player lock; serialized with [`lm_live_post`] (a short critical section).
#[no_mangle]
pub unsafe extern "C" fn lm_live_drain() -> u32 {
    live_apply()
}

// -- scheduled changes (apply_at_ms; docs/design/synced-show.md) -------------
// set_uniforms / set_effect / set_crossfade / set_brightness may carry an apply
// time on the shared effect time base. One still ahead waits here as its raw frame
// (ledmapper_player::apply_queue) and the render task applies it at the first frame
// boundary at/after its due time (lm_sched_apply), in order, so fixtures given the
// same time change on the same frame. Late ones apply on arrival; a full queue
// applies its earliest early — nothing is dropped. The reply is sent on arrival.
// Under the player lock (lm_player_handle / the render task's frame start).

/// Frames that can wait, and the bytes they share. A scheduled ramp step is
/// ~20-60 B and a hub leads by ~150 ms, so a C6 holds a few at a time.
#[cfg(not(lm_cpu_400m))]
const SCHED_N: usize = 8;
#[cfg(not(lm_cpu_400m))]
const SCHED_BYTES: usize = 512;
#[cfg(lm_cpu_400m)]
const SCHED_N: usize = 16;
#[cfg(lm_cpu_400m)]
const SCHED_BYTES: usize = 2048;

static mut SCHED: ApplyQueue<SCHED_N, SCHED_BYTES> = ApplyQueue::new();

/// lm_sched_apply result bits: something applied / the output brightness changed
/// (main.cpp re-reads it, as after a handled set_brightness).
pub const SCHED_APPLIED: u32 = 1;
pub const SCHED_BRIGHTNESS: u32 = 2;

/// A scheduled arm whose time is still ahead: queue it and answer as the arm does
/// (playback_state / welcome — the state before the change) into `out`, recording
/// what main.cpp's persist step keys on. Returns the reply length; None: not one,
/// dispatch normally. Out of line, encoding its own reply, so lm_player_handle's
/// frame gains no ServerMessage-sized slot (its stack bound is tight).
#[inline(never)]
unsafe fn sched_intercept(frame: &[u8], now_ms: i64, out: *mut u8, out_cap: usize) -> Option<i32> {
    let at = match client_arm(frame)? {
        CArm::SetUniforms(m) => m.apply_at_ms(),
        CArm::SetEffect(m) => {
            // The start of a held direct load ("fx_hold"): it loads on this set_effect's
            // frame, or here and now without a time (or when its time has passed).
            let due = apply_due(m.apply_at_ms(), player().time_base_ms(), now_ms);
            if let Some(n) = start_held(&m, due, out, out_cap) {
                return Some(n);
            }
            m.apply_at_ms()
        }
        CArm::SetCrossfade(m) => m.apply_at_ms(),
        CArm::SetBrightness(m) => m.apply_at_ms(),
        // A hold the transport didn't take (only the C6 netstack's dispatch does): refused,
        // never loaded on arrival. Except a stored file's replay (lm_player_replay): a held
        // load is persisted as its submit_effect{hold}, and at boot it is the effect to run.
        CArm::SubmitEffect(m) if m.hold() && !REPLAYING => {
            return Some(encode_reply(&fx_error("busy", "held loads are not taken on this path"), out, out_cap));
        }
        _ => return None,
    };
    let Some(due) = apply_due(at, player().time_base_ms(), now_ms) else {
        // A glide on arrival ("xf_ramp"): started here, from this frame on (the session
        // core only cuts).
        if let Some(CArm::SetCrossfade(m)) = client_arm(frame) {
            if m.duration_ms() > 0 {
                // Between two loaded decks it starts one frame on (xf_arrival_lead_ms), so the
                // crossfade hold paces its first two-deck frame already.
                let start = now_ms + xf_arrival_lead_ms();
                if start > now_ms {
                    XF_GLIDE_DUE = XF_GLIDE_DUE.min(start);
                }
                sched_ffi::start_xf_ramp(m.position(), m.mode(), m.duration_ms(), m.curve(), start);
                return Some(encode_reply(&player().welcome_reply(), out, out_cap));
            }
        }
        return None;
    };
    let reply = match client_arm(frame)? {
        CArm::SetUniforms(_) => {
            note_set_uniforms(frame);
            player().playback_reply()
        }
        CArm::SetEffect(m) => {
            FX_LAST_DECK = deck_index(m.deck()) as u32;
            player().playback_reply()
        }
        _ => player().welcome_reply(),
    };
    if let Some(CArm::SetCrossfade(m)) = client_arm(frame) {
        if m.duration_ms() > 0 {
            XF_GLIDE_DUE = XF_GLIDE_DUE.min(due);
        }
    }
    let q = &mut *addr_of_mut!(SCHED);
    q.push(due, frame, |f| {
        sched_apply_frame(f);
    });
    Some(encode_reply(&reply, out, out_cap))
}

/// Apply one scheduled frame's change (no reply). Returns SCHED_* bits.
unsafe fn sched_apply_frame(frame: &[u8]) -> u32 {
    if frame.first() == Some(&sched_ffi::INTERNAL) {
        return sched_ffi::apply_internal(frame);
    }
    match client_arm(frame) {
        Some(CArm::SetUniforms(_)) => apply_set_uniforms(frame),
        Some(CArm::SetEffect(m)) => apply_set_effect(m.effect_id(), deck_index(m.deck())),
        // A glide ("xf_ramp") starts on its frame, every fixture given it on the same one.
        Some(CArm::SetCrossfade(m)) if m.duration_ms() > 0 => {
            XF_GLIDE_DUE = i64::MAX;
            sched_ffi::start_xf_ramp(m.position(), m.mode(), m.duration_ms(), m.curve(), sched_ffi::frame_ms());
        }
        Some(CArm::SetCrossfade(m)) => {
            note_xf_toward(m.position());
            player().set_crossfade(m.position(), m.mode());
        }
        Some(CArm::SetBrightness(m)) => {
            player().set_output_brightness(m.brightness());
            return SCHED_APPLIED | SCHED_BRIGHTNESS;
        }
        _ => return 0,
    }
    SCHED_APPLIED
}

/// Render task, at the start of every frame (before update()): apply the scheduled
/// changes due by `now_ms` (device clock, millis), in order. Returns SCHED_* bits.
///
/// # Safety
/// Under the player lock.
#[no_mangle]
pub unsafe extern "C" fn lm_sched_apply(now_ms: i64) -> u32 {
    sched_ffi::set_frame_ms(now_ms);
    // The schedule's brightness ramp / timed crossfade (a few float ops while one runs).
    let staged = staged_due(now_ms);
    let mut bits = staged | sched_ffi::ramps_frame(now_ms);
    // A staged effect load due on this frame: what is scheduled for its time or later
    // applies after it (lm_fx_staged_apply), on this frame, so the incoming effect's start
    // values (set_uniforms{effect_id}, "fx_values_for") land on it, not on the outgoing one.
    let upto = match *addr_of!(STAGED) {
        Some(s) if staged != 0 && now_ms - s.due < STAGED_DEFER_MS => s.due - 1,
        _ => now_ms,
    };
    let q = &mut *addr_of_mut!(SCHED);
    if q.next_due().map_or(true, |d| d > upto) {
        return bits;
    }
    q.pop_due(upto, |f| bits |= sched_apply_frame(f));
    bits
}

/// How long changes due with a staged load wait for it (lm_fx_staged_apply runs on the
/// same frame; a build that never calls it doesn't hold them past this).
const STAGED_DEFER_MS: i64 = 1000;

/// The `now - epoch` (ms) a staged load's first frame counts its dt from: its due time on
/// the time base (device ms `due`, epoch `epoch_ms`), so update() sees the time since the
/// apply instant. None off the time base (dt is then the frame period, as before).
pub fn staged_first_prev(due_ms: i64, epoch_ms: Option<i64>) -> Option<i64> {
    epoch_ms.map(|e| (due_ms - e).max(0))
}

/// How long after a scheduled change's due time an idle render pass wakes for it: past
/// a quarter grid period (3.125 ms), so that pass's apply time (grid_sched_ms: the nearest
/// grid point within a quarter period, else plain time) is at or after the due time.
pub const SCHED_WAKE_AFTER_MS: i64 = 4;

/// How long the render task may sleep (ms) when it would sleep `sleep_ms`: no later than
/// [`SCHED_WAKE_AFTER_MS`] past the next scheduled change (`next_due`, device ms), so a
/// change due while the lamp is idle (which otherwise polls every 100 ms) lands on time.
/// Past that wake a change still pending is not waited for here (lm_sched_apply holds it
/// for a reason): never a 1 ms spin.
pub fn sched_wake_ms(next_due: Option<i64>, now_ms: i64, sleep_ms: u32) -> u32 {
    match next_due.map(|d| d.saturating_add(SCHED_WAKE_AFTER_MS)) {
        Some(w) if w > now_ms && w - now_ms < sleep_ms as i64 => (w - now_ms) as u32,
        _ => sleep_ms,
    }
}

/// The render task's sleep (ms) capped at the next scheduled change ([`sched_wake_ms`]):
/// the staged effect load (unless held for its set_effect) and the apply queue.
///
/// # Safety
/// Under the player lock (reads the staged load and the schedule).
#[no_mangle]
pub unsafe extern "C" fn lm_sched_wake_ms(now_ms: i64, sleep_ms: u32) -> u32 {
    let staged = match *addr_of!(STAGED) {
        Some(s) if s.due != HELD && (*done_slot(s.direct)).is_none() => Some(s.due),
        _ => None,
    };
    let queued = (*addr_of!(SCHED)).next_due();
    let next = match (staged, queued) {
        (Some(a), Some(b)) => Some(a.min(b)),
        (a, b) => a.or(b),
    };
    sched_wake_ms(next, now_ms, sleep_ms)
}

// -- a staged effect load (mesh M6, docs/design/mesh-m6.md) ------------------
// A shared effect (a whole submit_effect frame, up to the effect buffer's 4 KiB of
// .fxb) reaches every member before its show-clock time; each one hands the frame
// here, and the render task loads it at the first frame boundary at/after that
// time, so every fixture switches on the same frame (as a scheduled set_effect).
// The frame stays the mesh's (a heap buffer in its block) until loopTask has taken
// the outcome back (lm_fx_staged_take) and persisted it like a deck-A upload.

/// lm_sched_apply bit: the staged effect loaded this frame (main.cpp logs it).
pub const SCHED_LOADED: u32 = 4;
/// lm_sched_apply bit: the staged effect is due on this frame: main.cpp loads it now
/// (lm_fx_staged_apply) on a stack deep enough for a load (the render task's is not).
pub const SCHED_STAGED_DUE: u32 = 8;

#[derive(Clone, Copy)]
struct StagedLoad {
    due: i64,
    frame: *const u8,
    len: usize,
    /// A direct upload held for its set_effect ("fx_hold"), not the mesh's: its outcome
    /// goes to DIRECT_DONE, and the mesh's stage / take / cancel never touch it.
    direct: bool,
    /// A kiosk visitor's own effect (kiosk_ffi: unloaded on the return to the show).
    scratch: bool,
    /// A mesh share: when it was accepted on this lamp (esp_timer us). At its time it is
    /// handed back unloaded ([`STAGED_SUPERSEDED`]) if the user chose something else for its
    /// deck since (lm_fx_user_chose_since). Unused for a direct held load.
    since_us: i64,
}

static mut STAGED: Option<StagedLoad> = None;
/// lm_fx_staged_take outcome: not loaded, the user chose something else for its deck after
/// the share was accepted here (lm_fx_user_chose_since).
pub const STAGED_SUPERSEDED: u32 = 3;
/// lm_fx_stage's answer when the user chose something else for its deck after `since_us`:
/// not staged (the share is older than that choice on this lamp).
pub const STAGE_SUPERSEDED: i32 = 2;

/// The deck a staged frame loads onto.
unsafe fn staged_deck(s: &StagedLoad) -> usize {
    match client_arm(core::slice::from_raw_parts(s.frame, s.len)) {
        Some(CArm::SubmitEffect(m)) => deck_index(m.deck()),
        _ => 0,
    }
}

// -- the user's last choice per deck (#1939) ------------------------------------------
// "The later user choice wins": a mesh share that reached this lamp (accepted by the gateway,
// or first heard of by a member) BEFORE the user chose something else for its deck here never
// switches in over that choice, at whatever stage it is (fetching, staged, loading now). A
// share accepted after the choice wins as usual. Only the user's own orders count, by the
// moment they arrived here: an app's or a relayed control's submit_effect / set_effect /
// load_stored_effect (also a timed one, counted on arrival). Not a loop's or a schedule's step,
// not the timed queue applying something sent earlier, not a share or catch-up dispatched by
// the mesh, not a power transition's replay, not a kiosk visitor's own effect, not the boot
// replay, and not a load that failed. Local monotonic time (esp_timer), never mesh time: it is
// compared only on this lamp, and mesh time can restart near 0.

/// esp_timer us when the user's last choice for deck A / B arrived (i64::MIN: none this boot).
static mut USER_CHOICE_US: [i64; 2] = [i64::MIN; 2];
/// Set by the transport around a dispatch that is the mesh's own (a share's or a catch-up's
/// frames): not the user's choice.
static mut LOADS_NOT_USER: bool = false;

/// The transport: the frames it dispatches now are (true) or aren't the mesh's own.
///
/// # Safety
/// Under the player mutex.
#[no_mangle]
pub unsafe extern "C" fn lm_fx_loads_not_user(on: bool) {
    LOADS_NOT_USER = on;
}

/// Whether the user chose something for deck `deck` after `since_us` (esp_timer us): a mesh
/// share accepted at `since_us` is then older than that choice here and must not switch in.
///
/// # Safety
/// Under the player mutex (or a racy read of one i64, harmless: loopTask writes it).
#[no_mangle]
pub unsafe extern "C" fn lm_fx_user_chose_since(deck: u32, since_us: i64) -> bool {
    (*addr_of!(USER_CHOICE_US)).get(deck as usize).is_some_and(|&t| t > since_us)
}

/// The deck `frame` chooses what shows on, if it is such an order (see above).
fn choice_deck(frame: &[u8]) -> Option<usize> {
    match client_arm(frame) {
        Some(CArm::SubmitEffect(m)) if !m.store() && m.power_slot() == 0 && !m.hold() => Some(deck_index(m.deck())),
        Some(CArm::SetEffect(m)) if !m.effect_id().is_empty() => Some(deck_index(m.deck())),
        Some(CArm::LoadStoredEffect(m)) => Some(deck_index(m.deck())),
        _ => None,
    }
}

/// `frame` (answered `ok`) was handled now: if it is the user's choice for a deck, note when.
unsafe fn note_user_choice(frame: &[u8], ok: bool) {
    if !ok || LOADS_NOT_USER || REPLAYING {
        return;
    }
    if let Some(d) = choice_deck(frame) {
        if !kiosk_ffi::deck_scratch(d) && !kiosk_ffi::msg_locked() {
            if let Some(t) = (*addr_of_mut!(USER_CHOICE_US)).get_mut(d) {
                *t = clock_ffi::raw_mono_us();
            }
        }
    }
}

/// A deck load that main.cpp did itself (load_stored_effect, lm_fxs_load): as above.
pub(crate) unsafe fn note_user_load(d: usize, ok: bool) {
    note_user_load_at(d, ok, clock_ffi::raw_mono_us());
}

/// As [`note_user_load`], at `at_us` (a scene cue notes both decks at its own arrival).
/// Whether it counted as the user's.
pub(crate) unsafe fn note_user_load_at(d: usize, ok: bool, at_us: i64) -> bool {
    if ok && !LOADS_NOT_USER && !REPLAYING && !kiosk_ffi::deck_scratch(d) && !kiosk_ffi::msg_locked() {
        if let Some(t) = (*addr_of_mut!(USER_CHOICE_US)).get_mut(d) {
            *t = at_us;
            return true;
        }
    }
    false
}

/// An applied staged frame, its length, its outcome (1 loaded, 2 refused, 3 superseded), its deck, and
/// whether a kiosk visitor sent it (never kept).
type StagedDone = (*const u8, usize, u8, u8, bool);
/// The mesh's, until taken.
static mut STAGED_DONE: Option<StagedDone> = None;
/// As STAGED_DONE, for a direct held load (lm_fx_direct_take).
static mut DIRECT_DONE: Option<StagedDone> = None;
/// A held direct load waits for its set_effect: due never, until one names it.
const HELD: i64 = i64::MAX;
/// When the direct load was held (lm_fx_direct_expire drops it after a while).
static mut DIRECT_HELD_AT: i64 = 0;

unsafe fn done_slot(direct: bool) -> *mut Option<StagedDone> {
    if direct {
        addr_of_mut!(DIRECT_DONE)
    } else {
        addr_of_mut!(STAGED_DONE)
    }
}

unsafe fn staged_due(now_ms: i64) -> u32 {
    match *addr_of!(STAGED) {
        Some(s) if s.due <= now_ms && (*done_slot(s.direct)).is_none() => SCHED_STAGED_DUE,
        _ => 0,
    }
}

/// Load the staged effect frame (it is due: [`SCHED_STAGED_DUE`]). The render task calls
/// it at that frame's start, on the mesh's tick stack (a load's frames are deeper than the
/// render task's stack). Returns SCHED_* bits.
///
/// # Safety
/// Under the player lock.
#[no_mangle]
pub unsafe extern "C" fn lm_fx_staged_apply() -> u32 {
    let Some(s) = (*addr_of_mut!(STAGED)).take() else { return 0 };
    apply_staged(s)
}

/// Set by start_held: lm_player_handle loads the held frame once sched_intercept returns
/// (its set_effect had no time, or its time has passed), in its own frame as any upload's
/// load (loopTask's stack bound), not on top of sched_intercept's.
static mut HELD_LOAD_NOW: bool = false;

/// The held frame lm_player_handle just loaded (`ok`: it loaded): its outcome, for loopTask.
#[inline(never)]
unsafe fn held_done(s: StagedLoad, ok: bool) {
    let d = match client_arm(core::slice::from_raw_parts(s.frame, s.len)) {
        Some(CArm::SubmitEffect(m)) => deck_index(m.deck()) as u8,
        _ => 0,
    };
    *done_slot(s.direct) = Some((s.frame, s.len, if ok { 1 } else { 2 }, d, s.scratch));
}

unsafe fn apply_staged(s: StagedLoad) -> u32 {
    if !s.direct && lm_fx_user_chose_since(staged_deck(&s) as u32, s.since_us) {
        *done_slot(s.direct) = Some((s.frame, s.len, STAGED_SUPERSEDED as u8, staged_deck(&s) as u8, s.scratch));
        return SCHED_APPLIED;
    }
    // The loopTask's persist step reads these after its own dispatches: keep them.
    let (deck_was, store_was) = (FX_LAST_DECK, effect_store::LAST_WAS_STORE);
    kiosk_ffi::set_loading_scratch(s.scratch);
    let r = handle_submit_effect(core::slice::from_raw_parts(s.frame, s.len));
    FX_LAST_DECK = deck_was;
    effect_store::LAST_WAS_STORE = store_was;
    let ok = matches!(r.r#msg, Some(pb::ServerMessage_::Msg::ResultReady(_)));
    if ok {
        // The new effect starts at its apply instant, not at the frame that loaded it:
        // this frame's dt (lm_fx_clock) is the time since `due`, so every member's
        // integrators start from the same shared instant however late its frame came.
        if let Some(p) = staged_first_prev(s.due, player().time_base_ms()) {
            FX_TB_PREV_SINCE = Some(p);
        }
        // A group change pauses a running loop at its switch (a direct held load is the
        // bridge's own and already went through the player's handler).
        if !s.direct {
            loop_ffi::share_applied();
        }
    }
    let d = match client_arm(core::slice::from_raw_parts(s.frame, s.len)) {
        Some(CArm::SubmitEffect(m)) => deck_index(m.deck()) as u8,
        _ => 0,
    };
    *done_slot(s.direct) = Some((s.frame, s.len, if ok { 1 } else { 2 }, d, s.scratch));
    // What lm_sched_apply held back for this load: its start values, after it.
    let mut bits = SCHED_APPLIED | SCHED_LOADED;
    (*addr_of_mut!(SCHED)).pop_due(sched_ffi::frame_ms(), |f| bits |= sched_apply_frame(f));
    bits
}

/// Stage `frame` (a submit_effect, `len` bytes, kept valid by the caller until it is
/// taken back) to load at `apply_at_ms` on the shared time base. `since_us`: when the share
/// was accepted on this lamp (esp_timer us). 1: staged (an earlier staged frame not yet
/// applied is handed back in `*replaced`, refused); 0: its time has passed or there is no
/// time base (dispatch it now instead, after lm_fx_user_chose_since); -1: refused;
/// [`STAGE_SUPERSEDED`]: the user chose something else for its deck since: not staged.
///
/// # Safety
/// Under the player mutex; `frame` valid for `len` bytes until taken back.
#[no_mangle]
pub unsafe extern "C" fn lm_fx_stage(
    frame: *const u8,
    len: usize,
    apply_at_ms: u32,
    now_ms: i64,
    since_us: i64,
    replaced: *mut *const u8,
) -> i32 {
    if frame.is_null() || len == 0 {
        return -1;
    }
    // A deck load only (never the effect store: no flash writes on the render task).
    let deck = match client_arm(core::slice::from_raw_parts(frame, len)) {
        Some(CArm::SubmitEffect(m)) if !m.store() => deck_index(m.deck()),
        _ => return -1,
    };
    if lm_fx_user_chose_since(deck as u32, since_us) {
        return STAGE_SUPERSEDED;
    }
    // A direct upload held for its start ("fx_hold") is the bridge's: refused, as a
    // load the render task can't take now (the mesh then loads it on its control path).
    if matches!(*addr_of!(STAGED), Some(s) if s.direct) {
        return -1;
    }
    let Some(due) = apply_due(Some(apply_at_ms), player().time_base_ms(), now_ms) else { return 0 };
    if !replaced.is_null() {
        *replaced = (*addr_of!(STAGED)).map_or(core::ptr::null(), |s| s.frame);
    }
    STAGED = Some(StagedLoad { due, frame, len, direct: false, scratch: kiosk_ffi::visitor_load(), since_us });
    1
}

/// The staged frame the render task applied: its pointer and length in `*frame` /
/// `*len`, its deck in `*deck`, and 1 (loaded), 2 (refused) or 3 ([`STAGED_SUPERSEDED`]: a
/// newer direct load onto its deck came first, not loaded); 0 while none is done.
/// Drop the frame (and persist a loaded deck-A one) after.
///
/// # Safety
/// Under the player mutex; the out pointers valid.
#[no_mangle]
pub unsafe extern "C" fn lm_fx_staged_take(frame: *mut *const u8, len: *mut usize, deck: *mut u32) -> u32 {
    let Some((f, n, r, d, _)) = (*addr_of_mut!(STAGED_DONE)).take() else { return 0 };
    *frame = f;
    *len = n;
    *deck = d as u32;
    r as u32
}

/// Forget a staged frame (the mesh turns off and frees it): the pointer, or null.
///
/// # Safety
/// Under the player mutex.
#[no_mangle]
pub unsafe extern "C" fn lm_fx_stage_cancel() -> *const u8 {
    match *addr_of!(STAGED) {
        Some(s) if !s.direct => {
            STAGED = None;
            s.frame
        }
        _ => core::ptr::null(),
    }
}

// A direct upload held to load on a given frame (feature "fx_hold", D-680): several
// standalone players load an effect onto the deck that shows, on one frame, with the
// running effect playing until then. submit_effect{hold} is checked as a load would be
// and its frame kept (a copy the transport made, which also carries the stack the load
// runs on: main.cpp); a set_effect naming it (same effect_id and deck) marks it due on
// its apply_at_ms frame, and the render task loads it as a mesh share's staged load
// (lm_fx_staged_apply). loopTask then takes the outcome (lm_fx_direct_take), persists a
// deck-A load and frees the copy.

/// Whether `frame` is a submit_effect to hold (the transport copies it for
/// [`lm_fx_hold`] instead of dispatching it).
///
/// # Safety
/// `frame` valid for `len` bytes.
#[no_mangle]
pub unsafe extern "C" fn lm_fx_is_hold(frame: *const u8, len: usize) -> u32 {
    if frame.is_null() || len == 0 || envelope_arm(core::slice::from_raw_parts(frame, len)) != Some(ARM_SUBMIT_EFFECT) {
        return 0;
    }
    matches!(client_arm(core::slice::from_raw_parts(frame, len)), Some(CArm::SubmitEffect(m)) if m.hold()) as u32
}

/// Hold the submit_effect{hold} `frame` (the caller's copy, null: no room for one) for its
/// set_effect. The reply goes into `out` (its length; -2 too small). `*kept` = 1: the
/// frame is held, keep it valid until it comes back from [`lm_fx_direct_take`] /
/// [`lm_fx_direct_expire`] (or as a later hold's `*replaced`); 0: free it. `*replaced`:
/// an earlier held frame this one replaces (free it), or null.
///
/// # Safety
/// Under the player mutex; `frame` valid for `len` bytes, the rest valid.
#[no_mangle]
pub unsafe extern "C" fn lm_fx_hold(
    frame: *const u8,
    len: usize,
    now_ms: i64,
    out: *mut u8,
    out_cap: usize,
    kept: *mut u32,
    replaced: *mut *const u8,
) -> i32 {
    *kept = 0;
    *replaced = core::ptr::null();
    let reply = match hold_frame(frame, len, now_ms, replaced) {
        Ok(id) => {
            *kept = 1;
            let mut r = pb::ResultReady::default();
            let _ = r.r#map_id.push_str(id);
            pb::ServerMessage { r#msg: Some(pb::ServerMessage_::Msg::ResultReady(r)) }
        }
        Err((code, msg)) => fx_error(code, msg),
    };
    encode_reply(&reply, out, out_cap)
}

unsafe fn hold_frame(
    frame: *const u8,
    len: usize,
    now_ms: i64,
    replaced: *mut *const u8,
) -> Result<&'static str, (&'static str, &'static str)> {
    if frame.is_null() || len == 0 {
        return Err(("no_memory", "no room to hold the effect"));
    }
    let f = core::slice::from_raw_parts(frame, len);
    let Some(CArm::SubmitEffect(m)) = client_arm(f) else { return Err(("bad_fxb", "submit_effect is malformed")) };
    if m.power_slot() != 0 {
        return Err(("bad_fxb", "a held load is a deck load"));
    }
    match lm_fx_check_effect(frame, len, false) {
        0 => {}
        2 => return Err(("effect_too_large", "effect too large")),
        _ => return Err(("bad_fxb", "effect does not parse")),
    }
    match *addr_of!(STAGED) {
        Some(s) if !s.direct => return Err(("busy", "a shared effect is staged")),
        Some(s) => *replaced = s.frame,
        None => {}
    }
    STAGED = Some(StagedLoad { due: HELD, frame, len, direct: true, scratch: kiosk_ffi::visitor_load(), since_us: 0 });
    DIRECT_HELD_AT = now_ms;
    let id = if pbview::has_field(m.as_bytes(), pv::SubmitEffectView::FIELD_EFFECT_ID) { m.effect_id() } else { "" };
    // The id borrows the held frame, which outlives the reply's encoding.
    Ok(core::mem::transmute::<&str, &'static str>(id))
}

/// A set_effect naming the held direct load (its effect_id and deck): it is due at
/// `due` (the set_effect's frame), or loads now (None: no time, or it has passed; on this
/// dispatch's stack, as any upload, so what follows the reply lands on it). The reply is
/// the set_effect's. None: no such load.
unsafe fn start_held(m: &pv::SetEffectView<'_>, due: Option<i64>, out: *mut u8, out_cap: usize) -> Option<i32> {
    let s = (*addr_of_mut!(STAGED)).as_mut()?;
    if !s.direct || s.due != HELD {
        return None;
    }
    let Some(CArm::SubmitEffect(h)) = client_arm(core::slice::from_raw_parts(s.frame, s.len)) else { return None };
    let hid = if pbview::has_field(h.as_bytes(), pv::SubmitEffectView::FIELD_EFFECT_ID) { h.effect_id() } else { "" };
    if hid != m.effect_id() || deck_index(h.deck()) != deck_index(m.deck()) {
        return None;
    }
    match due {
        Some(due) => s.due = due,
        None => {
            // Loaded by lm_player_handle right after this returns, under the same lock.
            s.due = i64::MIN / 2;
            HELD_LOAD_NOW = true;
        }
    }
    FX_LAST_DECK = deck_index(m.deck()) as u32;
    Some(encode_reply(&player().playback_reply(), out, out_cap))
}

/// The held direct frame the render task is about to load (the transport runs the load
/// on the stack that came with it), or null when the staged load is the mesh's or none.
///
/// # Safety
/// Under the player mutex.
#[no_mangle]
pub unsafe extern "C" fn lm_fx_direct_pending() -> *const u8 {
    match *addr_of!(STAGED) {
        Some(s) if s.direct => s.frame,
        _ => core::ptr::null(),
    }
}

/// The direct held load the render task did (or refused): the frame in `*frame` (free it
/// after), `*persist` = 1 when it loaded onto deck A and activated, not from a kiosk visitor
/// (persist it as a deck-A upload); 1 loaded, 2 refused, 0 none done.
///
/// # Safety
/// Under the player mutex; the out pointers valid.
#[no_mangle]
pub unsafe extern "C" fn lm_fx_direct_take(frame: *mut *const u8, len: *mut usize, persist: *mut u32) -> u32 {
    let Some((f, n, r, d, visitor)) = (*addr_of_mut!(DIRECT_DONE)).take() else { return 0 };
    *frame = f;
    *len = n;
    let act = matches!(client_arm(core::slice::from_raw_parts(f, n)), Some(CArm::SubmitEffect(m)) if m.activate());
    *persist = (r == 1 && d == 0 && act && !visitor) as u32;
    r as u32
}

/// Drop a held direct load no set_effect named within `max_ms` (the bridge went away):
/// its frame (free it), or null.
///
/// # Safety
/// Under the player mutex.
#[no_mangle]
pub unsafe extern "C" fn lm_fx_direct_expire(now_ms: i64, max_ms: i64) -> *const u8 {
    match *addr_of!(STAGED) {
        Some(s) if s.direct && s.due == HELD && now_ms - DIRECT_HELD_AT > max_ms => {
            STAGED = None;
            s.frame
        }
        _ => core::ptr::null(),
    }
}

/// Check a submit_effect frame a mesh share is about to distribute, as the load would
/// (its fxb parses, fits the effect buffer, is not a driver, and not a store write unless
/// `store_ok`: a "mesh_store" share), without loading it: 0 it would load, 1 bad_fxb,
/// 2 effect_too_large.
///
/// # Safety
/// `frame` valid for `len` bytes.
#[no_mangle]
pub unsafe extern "C" fn lm_fx_check_effect(frame: *const u8, len: usize, store_ok: bool) -> u32 {
    let Some(CArm::SubmitEffect(m)) = client_arm(core::slice::from_raw_parts(frame, len)) else { return 1 };
    if (m.store() && !store_ok) || !pbview::has_field(m.as_bytes(), pv::SubmitEffectView::FIELD_FXB) {
        return 1;
    }
    let fxb = m.fxb();
    if fxb.len() > FX_MAX_BYTES {
        return 2;
    }
    match Program::parse(fxb) {
        Ok(p) if p.flags & ledmapper_fx_vm::FLAG_DRIVER == 0 => 0,
        _ => 1,
    }
}

/// The look a mesh catch-up carries besides the effect (mesh M6): `len (2) ‖ frame`
/// entries, each an encoded ClientMessage: deck A's uniform values (committed), the
/// output brightness, the crossfade. Into `out`; returns the length (-1: too small).
///
/// # Safety
/// Under the player mutex; `out` valid for `cap` bytes.
#[no_mangle]
pub unsafe extern "C" fn lm_fx_scene_frames(out: *mut u8, cap: usize) -> i32 {
    let buf = core::slice::from_raw_parts_mut(out, cap);
    let mut o = 0usize;
    let mut put = |o: &mut usize, field: u32, body: &mut dyn FnMut(&mut PbOut)| -> bool {
        if *o + 2 >= cap {
            return false;
        }
        let n = write_arm(buf[*o + 2..].as_mut_ptr(), cap - *o - 2, field, |w| body(w));
        if n <= 0 {
            return false;
        }
        buf[*o..*o + 2].copy_from_slice(&(n as u16).to_be_bytes());
        *o += 2 + n as usize;
        true
    };
    // set_uniforms = 23 {values = 1, commit = 2 (true), deck = 3 (A)}.
    let d = DECK_A_IDX;
    if let Some(p) = deck(d).filter(|p| (**p).renders()) {
        {
            let ok = put(&mut o, 23, &mut |w: &mut PbOut| {
                write_current(w, 1, d, p);
                w.uint(2, 1);
            });
            if !ok {
                return -1;
            }
        }
    }
    // Deck B's uniform values too (deck = 3: 1), when it renders (D-465: a catch-up carries
    // deck B's effect).
    if let Some(p) = deck(DECK_B_IDX).filter(|p| (**p).renders()) {
        let ok = put(&mut o, 23, &mut |w: &mut PbOut| {
            write_current(w, 1, DECK_B_IDX, p);
            w.uint(2, 1);
            w.uint(3, 1);
        });
        if !ok {
            return -1;
        }
    }
    // set_brightness = 31 {brightness = 1 (double), commit = 3}; set_crossfade = 39 {position = 1}.
    let b = player().output_brightness() as f64;
    let x = player().crossfade() as f64;
    for (field, v) in [(31u32, b), (39, x)] {
        let ok = put(&mut o, field, &mut |w: &mut PbOut| {
            w.key(1, 1);
            for byte in v.to_le_bytes() {
                w.byte(byte);
            }
            // commit = 3 (false): this lamp's brightness is only for now (a fade, a blink);
            // the one catching up must not keep it.
            if field == 31 && !player().kept_brightness.is_users(v) {
                w.key(3, 0);
                w.byte(0);
            }
        });
        if !ok {
            return -1;
        }
    }
    // set_fx_state = 102 {deck = 1, layout_hash = 2, time = 3, words = 4}: each deck's
    // `shared state`, taken here between frames, so it is one frame's consistent values.
    // Last, and left out (not an error) when it does not fit: the look still catches up.
    for (d, deck_no) in [(DECK_A_IDX, 0u64), (DECK_B_IDX, 1)] {
        let Some(p) = deck(d).filter(|p| (**p).renders()) else { continue };
        let (Some(prog), Some(vm)) = ((*p).prog.as_ref(), (*p).vm.as_ref()) else { continue };
        let n = prog.shared_words();
        if n == 0 {
            continue;
        }
        let hash = (*p).state_hash;
        let _ = put(&mut o, ARM_SET_FX_STATE, &mut |w: &mut PbOut| {
            w.uint(1, deck_no);
            w.fixed32(2, hash);
            w.fixed32(3, FX_F_TIME.to_bits());
            w.key(4, 2);
            w.varint((n * 4) as u64);
            vm.each_shared_word(prog, |x| {
                for b in x.to_le_bytes() {
                    w.byte(b);
                }
            });
        });
    }
    o as i32
}

/// set_fx_state (a mesh catch-up, docs/design/fx-mesh-state-and-agents.md): restore a
/// deck's `shared state` when its effect has the snapshot's layout, and have the next
/// update() cover the time since the snapshot. No reply.
///
/// # Safety
/// Under the player mutex (loopTask), like every handled frame.
unsafe fn handle_set_fx_state(frame: &[u8]) {
    let Some(CArm::SetFxState(m)) = client_arm(frame) else { return };
    let d = if m.deck() == 1 { DECK_B_IDX } else { DECK_A_IDX };
    let Some(p) = deck(d) else { return };
    FX_STATE_RESTORE = 2;
    if !(*p).loaded() || (*p).state_hash != m.layout_hash() {
        return;
    }
    let (Some(prog), Some(vm)) = ((*p).prog.as_ref(), (*p).vm.as_mut()) else { return };
    if !vm.restore_shared_le(prog, m.words()) {
        return;
    }
    // Both clocks are the mesh's show clock: the gap is transit + load time. A gap
    // outside 0..10 s means the time bases differ; restore the values, add nothing.
    let lag = FX_F_TIME - m.time();
    (*p).catchup_dt = if lag > 0.0 && lag < 10.0 { lag } else { 0.0 };
    FX_STATE_RESTORE = 1;
    FX_STATE_LAG_MS = ((*p).catchup_dt * 1000.0) as u32;
}

/// The last set_fx_state: 0 none, 1 restored, 2 refused (another layout, or no effect).
/// Read and cleared by main.cpp's mesh dispatch log ([`lm_fx_state_restored`]).
static mut FX_STATE_RESTORE: u32 = 0;
static mut FX_STATE_LAG_MS: u32 = 0;

/// The last set_fx_state's outcome (see `FX_STATE_RESTORE`), cleared; `*lag_ms` the
/// time the next update() adds.
///
/// # Safety
/// Under the player mutex; `lag_ms` valid.
#[no_mangle]
pub unsafe extern "C" fn lm_fx_state_restored(lag_ms: *mut u32) -> u32 {
    let r = FX_STATE_RESTORE;
    FX_STATE_RESTORE = 0;
    if !lag_ms.is_null() {
        *lag_ms = FX_STATE_LAG_MS;
    }
    r
}

/// Scheduled changes waiting (diagnostics / tests).
///
/// # Safety
/// Under the player lock.
#[no_mangle]
pub unsafe extern "C" fn lm_sched_len() -> u32 {
    (*addr_of!(SCHED)).len() as u32
}

// -- live-control acks (docs/design/live-control.md) ------------------------
// A live update (set_uniforms / set_crossfade) carrying a non-zero `seq` is
// answered with a tiny ControlAck{seq} instead of its legacy reply (playback_state
// / welcome). The handler still computes the legacy reply — main.cpp's persist
// logic keys on it — and the transport then swaps it for the ack via
// lm_take_control_ack. Single firmware thread (the loop task), like UNIFORMS_COMMIT.

/// The seq of the live update just handled (0: none, or a legacy update).
static mut CONTROL_ACK_SEQ: u32 = 0;
/// Whether the frame just handled was a live-control update (set_uniforms,
/// set_crossfade, blend_keypoints), seq'd or not: main.cpp holds a pending
/// flash save off while a control stream is moving.
static mut LIVE_CONTROL: bool = false;

/// ServerMessage.control_ack's field number.
const SMSG_CONTROL_ACK: u32 = 41;

unsafe fn note_live_control(frame: &[u8], now_ms: i64) {
    CONTROL_ACK_SEQ = 0;
    LIVE_CONTROL = false;
    match client_arm(frame) {
        Some(CArm::SetUniforms(m)) => {
            LIVE_CONTROL = true;
            CONTROL_ACK_SEQ = m.seq();
        }
        Some(CArm::SetCrossfade(m)) => {
            LIVE_CONTROL = true;
            CONTROL_ACK_SEQ = m.seq();
            // EXPERIMENTAL: the P4 blends this crossfade on its PPA (not bit-exact).
            FX_XF_PPA = m.ppa_blend();
            // Before the session core applies it: which way the fade moves picks
            // the deck OSC drives mid-fade (the incoming one, #402). A scheduled
            // one decides that when it applies (sched_apply_frame).
            if apply_due(m.apply_at_ms(), player().time_base_ms(), now_ms).is_none() {
                note_xf_toward(m.position());
            }
        }
        Some(CArm::BlendKeypoints(_)) => LIVE_CONTROL = true,
        // What a user sets is what a restart comes back with (#2256): not a value marked as
        // only for now, not a kiosk visitor's. (One scheduled a moment ahead counts from now.)
        Some(CArm::SetBrightness(m)) if m.commit().unwrap_or(true) && !REPLAYING && !kiosk_ffi::msg_locked() => {
            player().kept_brightness.note(m.brightness(), now_ms);
        }
        _ => {}
    }
    // A seq'd control is the live channel: a live show holds the schedule (D-567).
    if CONTROL_ACK_SEQ != 0 {
        sched_ffi::note_live();
    }
}

/// Which deck OSC drives once the crossfade moves to `pos` (#402).
unsafe fn note_xf_toward(pos: f64) {
    let new = if pos.is_finite() { (pos as f32).clamp(0.0, 1.0) } else { 0.0 };
    OSC_XF_TOWARD = osc_xf_toward(player().crossfade(), new, OSC_XF_TOWARD);
}

/// Encode `ServerMessage{control_ack{seq}}` into `out`; its length (<= 8 bytes),
/// or None when `out` is too small.
pub fn encode_control_ack(seq: u32, out: &mut [u8]) -> Option<usize> {
    let mut inner = PbOut { buf: None, n: 0, ok: true };
    inner.uint(1, seq as u64);
    let mut o = PbOut { buf: Some(out), n: 0, ok: true };
    o.key(SMSG_CONTROL_ACK, 2);
    o.varint(inner.n as u64);
    o.uint(1, seq as u64);
    if o.ok {
        Some(o.n)
    } else {
        None
    }
}

/// If the frame lm_player_handle just handled was a seq'd live update, replace
/// the reply with its ControlAck: writes it to `out` and returns its length; 0
/// leaves the reply as it is (a legacy client, or not a live update). Call after
/// the reply's persistence has been decided.
///
/// # Safety
/// `out` must point to `out_cap` writable bytes; loop task only.
#[no_mangle]
pub unsafe extern "C" fn lm_take_control_ack(out: *mut u8, out_cap: usize) -> i32 {
    let seq = CONTROL_ACK_SEQ;
    CONTROL_ACK_SEQ = 0;
    if seq == 0 || out.is_null() {
        return 0;
    }
    let out = core::slice::from_raw_parts_mut(out, out_cap);
    encode_control_ack(seq, out).map_or(0, |n| n as i32)
}

/// Whether the frame lm_player_handle just handled was a live-control update.
///
/// # Safety
/// Loop task only, after `lm_player_handle`.
#[no_mangle]
pub unsafe extern "C" fn lm_last_was_live_control() -> bool {
    LIVE_CONTROL
}

/// Drop the resident topology (geometry + per-LED cache). The geometry
/// borrows the arena, so this must run before the arena is reset.
unsafe fn reset_topo_cache() {
    store_changed();
    TOPO_DIGEST = None;
    FX_MEMO_DIRTY = true; // led.seg/s/branch (and, via a map upload, pos/uv) change
    *addr_of_mut!(GEOM) = None;
    for e in topo_store().iter_mut() {
        *e = FxLedTopo::NONE;
    }
    FX_TOPO_READY = false;
}

/// main.cpp: let the render task have the player lock for a frame if it is waiting,
/// mid map decode (#2071). Only while a whole-frame map is being dispatched (a no-op
/// otherwise: the windowed decode drops the lock per block already). The host builds have
/// no render task.
#[cfg(not(feature = "host_store"))]
extern "C" {
    fn lm_map_decode_yield();
}
#[cfg(feature = "host_store")]
unsafe fn lm_map_decode_yield() {}

/// LEDs decoded between lm_map_decode_yield calls: ~1 ms of decode on the C6 (a 150-LED
/// map held the lock 10.5 ms in one piece and cost a frame per upload, #2071).
const MAP_YIELD_LEDS: u32 = 16;

/// A map upload STREAMS each LED's position into FX_LED_POS (never a resident
/// StoredMap) and replaces the topology (meaningless against a different solve).
unsafe fn handle_map_upload<R: PbRead<Error = Infallible>>(
    reader: R,
    total: usize,
) -> pb::ServerMessage {
    // What the new map is compared with at commit: the same map again keeps what was
    // built on it (#1453).
    let prev = match (*addr_of!(MAP_META)).clone() {
        Some((id, n)) => Some((id, n, MAP_POS_HASH)),
        None if FILES_ONLY => (*addr_of!(FILES_META)).clone(), // a safe start: the stored file
        None => None,
    };
    MAP_SAME = false;
    store_changed(); // the positions change in place from here on
    // The render keeps playing while this map decodes: a map uploaded in windows streams off
    // flash, and main.cpp (upload_refill_map) lets the render run during each block read
    // (~14 ms each on the C6; holding the player lock across them froze the render 0.86 ms
    // per LED, 440 ms at 512 LEDs). So the map's id and LED count, the groups, topology and
    // the caches' flags stay the current map's until the decode ends, and the new positions
    // are written in place as they come (LEDs not reached yet keep theirs). A cache a frame
    // rebuilds meanwhile is dropped again below. The mapped bits collect the LEDs this map
    // names (their readers on the render path are the flag-gated rebuilds).
    mapped_store().fill(0);
    let mut pos_hash: u32 = 0x811c_9dc5;
    let mut since_yield: u32 = 0;
    let res = decode_submit_map_streamed(reader, total, |_idx, led_count, led| {
        // The render may play a frame here: the same in-place contract as the windowed
        // decode's block reads (the comment above).
        since_yield += 1;
        if since_yield >= MAP_YIELD_LEDS {
            since_yield = 0;
            lm_map_decode_yield();
        }
        pos_hash = pos_hash_led(pos_hash, led);
        // Key by the LED's id, not its list position: a map with unmapped LEDs
        // omits them, so positions past the first gap would land in the wrong
        // slot. Ids past the strip (led_count) or the render cap aren't stored
        // (the strip can't drive them); the decode still validates the frame.
        let i = led.id as usize;
        if led.id < led_count && i < fx_cap() {
            pos_set(i, led.xyz);
            mapped_store()[i / 32] |= 1 << (i % 32);
        }
        Ok(())
    });
    let same = match (&res, &prev) {
        (Ok((id, n)), Some((pid, pn, ph))) => id == pid && n == pn && pos_hash == *ph,
        _ => false,
    };
    if !same {
        // A new map drops the groups (D-704): they name LED ids of the old one. So do the
        // group modules (the decks keep their lanes, STALE: gm.rs) and the topology. The
        // stored map again (same id, LED count and positions) keeps them all (#1453).
        groups_forget();
        gm::groups_changed();
        reset_topo_cache();
    }
    FX_MEMO_DIRTY = true; // pos/uv were rewritten
    FX_UV_READY = false; // positions changed → uv bounds stale
    FX_ROOM_READY = false; // ...and so are the room-frame positions
    // Nothing from the previous map may survive into this one: LEDs this map doesn't name
    // go back to the origin (then fill_unmapped interpolates those within its LED count);
    // a failed decode leaves no map at all.
    let ok = res.is_ok();
    for (i, p) in pos_store().iter_mut().enumerate() {
        if !ok || mapped_store()[i / 32] & (1 << (i % 32)) == 0 {
            *p = [F24::ZERO; 3];
        }
    }
    if !ok {
        mapped_store().fill(0);
        *addr_of_mut!(MAP_META) = None;
    }
    match res {
        Ok((map_id, led_count)) => {
            fill_unmapped((led_count as usize).min(fx_cap()));
            let reply = player().map_stored(map_id.as_str());
            *addr_of_mut!(MAP_META) = Some((map_id, led_count));
            MAP_POS_HASH = pos_hash;
            store_changed();
            MAP_SAME = same && matches!(reply.r#msg, Some(pb::ServerMessage_::Msg::ResultReady(_)));
            reply
        }
        Err(e) => upload_error(e),
    }
}

/// Whether the last map upload was the stored map again (same map_id, led_count and LED
/// positions), so it kept the LED groups, topology and group modules (#1453): main.cpp then
/// keeps their files. False after any other map, or a failed one.
///
/// # Safety
/// Loop task only, after the map upload's `lm_player_handle` / `lm_decode_upload_stream`.
#[no_mangle]
pub unsafe extern "C" fn lm_map_kept_fixture() -> bool {
    MAP_SAME
}

/// A topology upload STREAMS the per-LED associations into FX_LED_TOPO (seg holds
/// the raw segment_id until the first render frame resolves it to a segment
/// index) and keeps only the small per-segment geometry resident in the arena.
/// A failed / rejected decode rolls the whole thing back. The decode reads the
/// frame twice (count, then fill exactly-sized arrays); `rewind` resets `reader`
/// to the frame's first byte between the passes.
unsafe fn handle_topology_upload<R: PbRead<Error = Infallible>>(
    mut reader: R,
    rewind: impl FnMut(&mut R),
    total: usize,
) -> pb::ServerMessage {
    reset_topo_cache();
    arena_mut().reset();
    let mut assoc_hash = TopoDigest::HASH_SEED;
    let res = decode_submit_topology_streamed(&mut reader, rewind, total, arena_ref(), |a: &StoredAssociation| {
        assoc_hash = TopoDigest::assoc(assoc_hash, a);
        let i = a.led_id as usize;
        if i < fx_cap() && a.segment_id <= i16::MAX as u32 {
            topo_store()[i] = FxLedTopo {
                seg: a.segment_id as i16, // TEMP raw id; resolved in fx_rebuild_topo
                dperp_mm: mm_sat(a.d_perp),
                s: F24::new(a.foot_arclength), // TEMP foot (m); resolved to s
                dist: F24::ZERO,
            };
        }
        Ok(())
    });
    match res {
        Ok(geom) => {
            let reply = player().topology_stored(geom.map_id.as_str());
            if matches!(reply.r#msg, Some(pb::ServerMessage_::Msg::ResultReady(_))) {
                TOPO_DIGEST = Some(TopoDigest {
                    map_id: geom.map_id.clone(),
                    branch_points: geom.branch_points.len() as u32,
                    segments: geom.segments.len() as u32,
                    assoc_hash,
                });
                *addr_of_mut!(GEOM) = Some(geom); // FX_TOPO_READY stays false → resolved next frame
            } else {
                drop(geom);
                reset_topo_cache();
                arena_mut().reset();
            }
            reply
        }
        Err(e) => {
            reset_topo_cache();
            arena_mut().reset();
            upload_error(e)
        }
    }
}

// -- LED groups (docs/design/led-groups.md §2.6) ------------------------------

/// The C++ hook that reads the stored groups file (main.cpp kGroupsPath): `cap`
/// bytes from byte `file_off` of it into `out`. Returns the bytes read (< 0 on an
/// error). The host builds keep the file in RAM instead (`host_store`).
#[cfg(not(feature = "host_store"))]
extern "C" {
    fn lm_groups_read(file_off: u32, out: *mut u8, cap: usize) -> i32;
}

/// The host builds' groups "file": the last accepted submit_groups frame.
#[cfg(feature = "host_store")]
const HOST_GROUPS_CAP: usize = groups::MAX_ENCODED + 32;
#[cfg(feature = "host_store")]
static mut HOST_GROUPS: [u8; HOST_GROUPS_CAP] = [0; HOST_GROUPS_CAP];
#[cfg(feature = "host_store")]
static mut HOST_GROUPS_LEN: usize = 0;

#[cfg(feature = "host_store")]
unsafe fn lm_groups_read(file_off: u32, out: *mut u8, cap: usize) -> i32 {
    let file = &(*addr_of!(HOST_GROUPS))[..HOST_GROUPS_LEN];
    let off = (file_off as usize).min(file.len());
    let n = (file.len() - off).min(cap);
    core::ptr::copy_nonoverlapping(file.as_ptr().add(off), out, n);
    n as i32
}

/// Drop the stored groups (a new map, a clear, or a failed persist).
unsafe fn groups_forget() {
    store_changed();
    HAS_GROUPS = false;
    GROUPS_HASH = 0;
    GROUPS_BODY = (0, 0);
    #[cfg(feature = "host_store")]
    {
        HOST_GROUPS_LEN = 0;
    }
}

/// Whether groups are stored (main.cpp: after a submit_groups that answered
/// result_ready, false means it was a clear, so the file goes).
///
/// # Safety
/// Loop task only, after `lm_player_handle`.
#[no_mangle]
pub unsafe extern "C" fn lm_groups_stored() -> bool {
    HAS_GROUPS
}

/// main.cpp could not persist the groups it was just sent: forget them, so
/// get_stored_map never echoes a file that is not there.
///
/// # Safety
/// Loop task only.
#[no_mangle]
pub unsafe extern "C" fn lm_groups_forget() {
    groups_forget();
    gm::groups_changed();
}

/// The stored groups' hash (0 = none): what get_stored_map reports as groups_hash.
///
/// # Safety
/// Loop task only.
#[no_mangle]
pub unsafe extern "C" fn lm_groups_hash() -> u32 {
    if HAS_GROUPS {
        GROUPS_HASH
    } else {
        0
    }
}

/// submit_groups (feature "led_groups"): check the `LedGroups` body in place
/// against the stored map ([`groups::check_groups`]) and remember where it sits in
/// the frame; main.cpp persists the frame verbatim (it is the file the body is read
/// back from) and deletes the stored group modules. `clear` drops the groups. Reply
/// result_ready{map_id}, or error no_map / map_mismatch / bad_groups /
/// groups_too_large (the stored groups are kept on an error).
unsafe fn handle_submit_groups(frame: &[u8]) -> pb::ServerMessage {
    let v = match groups::parse_submit_groups(frame) {
        Ok(Some(v)) => v,
        _ => return dump_error("bad_groups", "malformed submit_groups"),
    };
    let map = (*addr_of!(MAP_META)).as_ref().map(|(id, c)| (id.clone(), *c));
    let mut r = pb::ResultReady::default();
    if v.clear {
        groups_forget();
        gm::groups_changed();
        if let Some((id, _)) = map {
            let _ = r.r#map_id.push_str(id.as_str());
        }
        return pb::ServerMessage { r#msg: Some(pb::ServerMessage_::Msg::ResultReady(r)) };
    }
    let Some((map_id, led_count)) = map else {
        return dump_error("no_map", "store a map before its groups");
    };
    let body = &frame[v.body_off..v.body_off + v.body_len];
    match groups::check_groups(body, led_count, map_id.as_str()) {
        Ok(info) => {
            #[cfg(feature = "host_store")]
            {
                if frame.len() > HOST_GROUPS_CAP {
                    return dump_error("groups_too_large", "the groups are over 4096 bytes");
                }
                (*addr_of_mut!(HOST_GROUPS))[..frame.len()].copy_from_slice(frame);
                HOST_GROUPS_LEN = frame.len();
            }
            store_changed();
            HAS_GROUPS = true;
            GROUPS_HASH = info.hash;
            GROUPS_BODY = (v.body_off as u32, v.body_len as u32);
            // The modules go; loaded decks keep their lanes (STALE) until a module for
            // these groups arrives (docs/design/led-groups.md §3.7).
            gm::groups_changed();
            let _ = r.r#map_id.push_str(map_id.as_str());
            pb::ServerMessage { r#msg: Some(pb::ServerMessage_::Msg::ResultReady(r)) }
        }
        Err(e) => dump_error(e.code(), e.message()),
    }
}

fn upload_error(e: StoreError) -> pb::ServerMessage {
    match e {
        StoreError::ArenaFull => upload_too_large(),
        _ => upload_malformed(),
    }
}

/// Stream a byte window of the stored map+topology re-encoded as a
/// MappingBundle, wrapped in a `ServerMessage{stored_map_chunk}`. The phone
/// requests [offset, offset+max_len) repeatedly until it has `total_len` bytes;
/// `no_map` when nothing is stored.
///
/// Encoded ZERO-COPY, straight into `out` — never through a by-value
/// `pb::StoredMapChunk`. That struct carries a `Vec<u8, 1024>` inline, so
/// materializing it would bloat EVERY `pb::ServerMessage` temporary in the
/// handler to ~1 KiB (the oneof is sized to its largest arm). The firmware
/// profile therefore shrinks `StoredMapChunk.data` to a stub (gen_main.rs) —
/// this is the only place the message is produced, and only the phone decodes
/// it. Returns the encoded length (or an encoded error / `-2` if `out` is small).
unsafe fn handle_get_stored_map(frame: &[u8], out: *mut u8, out_cap: usize) -> i32 {
    // The request, read in place: GetStoredMap = { offset:1, max_len:2 }.
    let Some(CArm::GetStoredMap(req)) = client_arm(frame) else {
        return encode_reply(&upload_malformed(), out, out_cap);
    };
    let offset = req.offset() as usize;
    let max_len = req.max_len().max(1) as usize;

    let Some((map_id, led_count)) = (*addr_of!(MAP_META)).as_ref().map(|(id, c)| (id.clone(), *c))
    else {
        return encode_reply(&dump_error("no_map", "no stored map to dump"), out, out_cap);
    };
    if let Err(e) = pull_check(offset, req.generation()) {
        return encode_reply(&e, out, out_cap);
    }
    // The resident caches hold only the LEDs below this start's capacity: a map with more is
    // served from its file (lm_stored_map_file) or not at all, never cut short (a pulled
    // partial map saved back would replace the whole one).
    if led_count as usize > fx_cap() {
        return encode_reply(&map_unreadable(), out, out_cap);
    }
    // Resolve the per-LED cache so FX_LED_TOPO.seg is the segment INDEX (not the
    // raw upload id); cheap after the first frame.
    fx_rebuild_topo();
    // Reconstruct the bundle from the resident caches (see dump::*_src): the
    // mapped LEDs (real ids, xyz from FX_LED_POS) + the unmapped ids (their
    // interpolated positions are a render detail, not map data), associations
    // recovered from FX_LED_TOPO with the segment_id read back out of the geometry.
    let n_leds = (led_count as usize).min(fx_cap());
    let led_each = |f: &mut dyn FnMut(u32, [f32; 3])| {
        for i in (0..n_leds).filter(|&i| led_mapped(i)) {
            f(i as u32, pos_get(i));
        }
    };
    let unmapped_each = |f: &mut dyn FnMut(u32)| {
        for i in (0..n_leds).filter(|&i| !led_mapped(i)) {
            f(i as u32);
        }
    };
    let msrc = dump::MapSrc {
        map_id: map_id.as_str(),
        led_count,
        led_each: &led_each,
        unmapped_each: &unmapped_each,
    };
    let geom = (*addr_of!(GEOM)).as_ref();
    let assoc_each = |f: &mut dyn FnMut(u32, u32, f32, f32)| {
        if let Some(g) = geom {
            let n = (led_count as usize).min(fx_cap());
            for i in 0..n {
                let e = &topo_store()[i];
                let si = e.seg_index();
                if si >= 0 && (si as usize) < g.segments.len() {
                    // The foot isn't resident: it is s * the segment length (s was
                    // clamped to the segment by the resolve).
                    let seg = &g.segments[si as usize];
                    f(
                        i as u32,
                        seg.id,
                        e.s.get() * seg.length,
                        e.dperp_mm as f32 * 0.001,
                    );
                }
            }
        }
    };
    let tsrc = geom.map(|g| dump::TopoSrc {
        map_id: g.map_id.as_str(),
        branch_points: g.branch_points,
        segments: g.segments,
        assoc_each: &assoc_each,
    });
    // The LED groups: read out of the stored frame (flash) only for the part of
    // the window they cover.
    let (g_off, g_len) = GROUPS_BODY;
    let groups_read = |off: usize, buf: &mut [u8]| -> usize {
        let n = lm_groups_read(g_off + off as u32, buf.as_mut_ptr(), buf.len());
        n.max(0) as usize
    };
    let gsrc = HAS_GROUPS.then(|| dump::GroupsSrc { len: g_len as usize, read: &groups_read });
    let total = dump::bundle_len_src(&msrc, tsrc.as_ref(), gsrc.as_ref());
    // Bound the chunk by the reply field capacity (StoredMapChunk.data).
    let cap = max_len.min(1024);
    let mut chunk = [0u8; 1024];
    let n = if offset < total {
        dump::encode_bundle_window_src(
            &msrc,
            tsrc.as_ref(),
            gsrc.as_ref(),
            offset,
            &mut chunk[..cap],
        )
    } else {
        0
    };
    encode_chunk(
        total,
        offset,
        &chunk[..n],
        geom.is_some(),
        HAS_GROUPS,
        if HAS_GROUPS { GROUPS_HASH } else { 0 },
        out,
        out_cap,
    )
}

/// `ServerMessage{ stored_map_chunk=15 { total_len=1, offset=2, data=3, has_topology=4,
/// has_groups=5, groups_hash=6 (fixed32), generation=7 } }`, straight into `out` (proto3 implicit
/// presence: fields at their default are omitted). `-2` if `out` is too small.
#[allow(clippy::too_many_arguments)]
unsafe fn encode_chunk(
    total: usize,
    offset: usize,
    data: &[u8],
    has_topo: bool,
    has_groups: bool,
    groups_hash: u32,
    out: *mut u8,
    out_cap: usize,
) -> i32 {
    let n = data.len();
    let mut inner_len = 0usize;
    if total > 0 {
        inner_len += 1 + varint_len(total as u64);
    }
    if offset > 0 {
        inner_len += 1 + varint_len(offset as u64);
    }
    if n > 0 {
        inner_len += 1 + varint_len(n as u64) + n;
    }
    if has_topo {
        inner_len += 2;
    }
    if has_groups {
        inner_len += 2;
    }
    if groups_hash != 0 {
        inner_len += 5;
    }
    let gen = STORE_GEN;
    inner_len += 1 + varint_len(u64::from(gen));
    let need = 1 + varint_len(inner_len as u64) + inner_len;
    if need > out_cap {
        return -2;
    }
    let ob = core::slice::from_raw_parts_mut(out, out_cap);
    let mut p = 0usize;
    ob[p] = (15 << 3) | 2;
    p += 1;
    wr_varint(ob, &mut p, inner_len as u64);
    if total > 0 {
        ob[p] = 1 << 3;
        p += 1;
        wr_varint(ob, &mut p, total as u64);
    }
    if offset > 0 {
        ob[p] = 2 << 3;
        p += 1;
        wr_varint(ob, &mut p, offset as u64);
    }
    if n > 0 {
        ob[p] = (3 << 3) | 2;
        p += 1;
        wr_varint(ob, &mut p, n as u64);
        ob[p..p + n].copy_from_slice(data);
        p += n;
    }
    if has_topo {
        ob[p] = 4 << 3;
        p += 1;
        ob[p] = 1;
        p += 1;
    }
    if has_groups {
        ob[p] = 5 << 3;
        p += 1;
        ob[p] = 1;
        p += 1;
    }
    if groups_hash != 0 {
        ob[p] = (6 << 3) | 5;
        p += 1;
        ob[p..p + 4].copy_from_slice(&groups_hash.to_le_bytes());
        p += 4;
    }
    ob[p] = 7 << 3;
    p += 1;
    wr_varint(ob, &mut p, u64::from(gen));
    p as i32
}

// -- get_stored_map from the stored files ---------------------------------------------
//
// A start with less capacity than the stored map has LEDs (an unconfigured lamp's 512, the
// P4's safe start) keeps only the LEDs below it resident; map.pb and topo.pb stay whole.
// So get_stored_map serves the map and the topology straight out of those files: the
// bundle's `map` is the stored submit_map's OutputMap bytes and its `topology` the stored
// submit_topology's Topology bytes, copied as they are (the client's own encoding, every
// LED at full precision), and its groups come out of groups.pb as before. Nothing of it is
// resident: a window reads only the bytes it covers.
//
// The files are served only when they are what is live: the map file's map_id, LED count
// and position hash, and the topology file's digest, must be the resident ones (checked
// once per stored generation by a pass over each file). Otherwise a map that is whole in
// RAM is served from RAM as before (main.cpp falls back to the locked dump on
// LM_STORED_RESIDENT); one that isn't answers `map_unreadable`, never a short list.

/// Which stored file `lm_stored_read` reads (main.cpp kMapPath / kTopoPath).
const FILE_MAP: u32 = 0;
const FILE_TOPO: u32 = 1;

/// lm_stored_map_file's answer when the files can't be served but RAM holds the whole map:
/// main.cpp then answers with the locked dump (lm_player_handle).
pub const LM_STORED_RESIDENT: i32 = -10;

/// The C++ hooks that read the stored files: `lm_stored_size` is the file's length (< 0:
/// missing or unreadable), `lm_stored_read` reads up to `cap` bytes from byte `off` (the
/// bytes read; < 0 on an error). main.cpp keeps the file open until the request is
/// answered. The host builds keep the files in RAM (`host_store`).
#[cfg(not(feature = "host_store"))]
extern "C" {
    fn lm_stored_size(which: u32) -> i32;
    fn lm_stored_read(which: u32, off: u32, out: *mut u8, cap: usize) -> i32;
}

/// The host builds' stored files: the last accepted submit_map / submit_topology frame,
/// kept as main.cpp keeps map.pb / topo.pb (`host_file_*`).
#[cfg(feature = "host_store")]
const HOST_FILE_CAP: usize = FX_TOPO_CAP * 48 + 4096;
#[cfg(feature = "host_store")]
static mut HOST_FILES: [[u8; HOST_FILE_CAP]; 2] = [[0; HOST_FILE_CAP]; 2];
/// Each file's length; None: no file.
#[cfg(feature = "host_store")]
static mut HOST_FILE_LEN: [Option<usize>; 2] = [None, None];
/// The frame lm_decode_upload_stream is decoding (host builds), as it is read.
#[cfg(feature = "host_store")]
static mut HOST_TEE: [u8; HOST_FILE_CAP] = [0; HOST_FILE_CAP];
#[cfg(feature = "host_store")]
static mut HOST_TEE_LEN: usize = 0;

#[cfg(feature = "host_store")]
unsafe fn lm_stored_size(which: u32) -> i32 {
    (*addr_of!(HOST_FILE_LEN))[which as usize].map_or(-1, |n| n as i32)
}

#[cfg(feature = "host_store")]
unsafe fn lm_stored_read(which: u32, off: u32, out: *mut u8, cap: usize) -> i32 {
    let Some(len) = (*addr_of!(HOST_FILE_LEN))[which as usize] else {
        return -1;
    };
    let file = &(*addr_of!(HOST_FILES))[which as usize][..len];
    let off = (off as usize).min(len);
    let n = (len - off).min(cap);
    core::ptr::copy_nonoverlapping(file.as_ptr().add(off), out, n);
    n as i32
}

/// Host builds: store `frame` as file `which` (too big for the host's file: no file, like a
/// failed write).
#[cfg(feature = "host_store")]
unsafe fn host_file_keep(which: u32, frame: &[u8]) {
    let w = which as usize;
    if frame.len() > HOST_FILE_CAP {
        (*addr_of_mut!(HOST_FILE_LEN))[w] = None;
        return;
    }
    (*addr_of_mut!(HOST_FILES))[w][..frame.len()].copy_from_slice(frame);
    (*addr_of_mut!(HOST_FILE_LEN))[w] = Some(frame.len());
}

/// Host builds: what main.cpp persist_if_upload does with an upload's files.
#[cfg(feature = "host_store")]
unsafe fn host_files_after_upload(arm: u32, frame: &[u8], reply: &pb::ServerMessage) {
    if !matches!(reply.r#msg, Some(pb::ServerMessage_::Msg::ResultReady(_))) {
        return;
    }
    if arm == ARM_SUBMIT_MAP {
        host_file_keep(FILE_MAP, frame);
        if !MAP_SAME {
            (*addr_of_mut!(HOST_FILE_LEN))[FILE_TOPO as usize] = None;
        }
    } else if arm == ARM_SUBMIT_TOPOLOGY {
        host_file_keep(FILE_TOPO, frame);
    }
}

/// Host builds, for a test: drop or cut stored file `which` (a missing / damaged file).
///
/// # Safety
/// Single-threaded host tests only.
#[cfg(feature = "host_store")]
#[no_mangle]
pub unsafe extern "C" fn lm_host_stored_truncate(which: u32, len: i32) {
    let w = which as usize;
    (*addr_of_mut!(HOST_FILE_LEN))[w] = if len < 0 {
        None
    } else {
        (*addr_of!(HOST_FILE_LEN))[w].map(|n| n.min(len as usize))
    };
}

/// Host builds, for a test: a safe start. The player starts over and nothing is replayed (no
/// map, topology or groups loaded: main.cpp fs_begin_and_restore), but the stored files stay.
///
/// # Safety
/// Single-threaded host tests only.
#[cfg(feature = "host_store")]
#[no_mangle]
pub unsafe extern "C" fn lm_host_safe_start_boot() {
    let files = *addr_of!(HOST_FILE_LEN);
    lm_player_init(64);
    *addr_of_mut!(HOST_FILE_LEN) = files;
    store_changed();
    lm_stored_files_only(true);
}

/// Bump the stored generation (see STORE_GEN).
unsafe fn store_changed() {
    STORE_GEN = STORE_GEN.wrapping_add(1).max(1);
}

/// FNV-1a 32 step of one map LED entry (id, xyz bits): MAP_POS_HASH.
fn pos_hash_led(h: u32, led: &ledmapper_store::StoredLed) -> u32 {
    let mut h = h;
    for w in [led.id, led.xyz[0].to_bits(), led.xyz[1].to_bits(), led.xyz[2].to_bits()] {
        for b in w.to_le_bytes() {
            h = (h ^ u32::from(b)).wrapping_mul(0x0100_0193);
        }
    }
    h
}

fn map_unreadable() -> pb::ServerMessage {
    dump_error("map_unreadable", "the stored map could not be read")
}

/// A pull's windows must all come from one stored map: the first (offset 0) takes the
/// generation, a later one of another generation ends the pull.
unsafe fn pull_check(offset: usize, req_gen: u32) -> Result<(), pb::ServerMessage> {
    if req_gen != 0 && req_gen != STORE_GEN {
        // A client that sends the generation back (GetStoredMap.generation) knows its pull
        // exactly; the rest are tied to the generation of the last offset-0 window.
        Err(dump_error("map_changed", "the stored map changed during the download: start again"))
    } else if offset == 0 {
        PULL_GEN = STORE_GEN;
        Ok(())
    } else if PULL_GEN != STORE_GEN {
        Err(dump_error("map_changed", "the stored map changed during the download: start again"))
    } else {
        Ok(())
    }
}

/// Where the bundle's parts sit in the stored files: (offset, length) of the OutputMap in
/// map.pb and of the Topology in topo.pb (None: no topology stored).
#[derive(Clone, Copy)]
struct FileLayout {
    map: (u32, u32),
    topo: Option<(u32, u32)>,
}

/// Read `buf.len()` bytes of file `which` from `off`; None on an error or a short file.
unsafe fn file_read_exact(which: u32, off: usize, buf: &mut [u8]) -> Option<()> {
    let mut got = 0usize;
    while got < buf.len() {
        let n = lm_stored_read(which, (off + got) as u32, buf[got..].as_mut_ptr(), buf.len() - got);
        if n <= 0 {
            return None;
        }
        got += n as usize;
    }
    Some(())
}

/// The (offset, length) of field `path[1]` inside field `path[0]` of the protobuf frame
/// that file `which` holds (`size` bytes): the stored ClientMessage's arm, then its
/// message. Reads only the field headers it walks.
unsafe fn file_body(which: u32, size: usize, path: [u32; 2]) -> Option<(u32, u32)> {
    let (mut pos, mut end) = (0usize, size);
    let mut depth = 0;
    while pos < end {
        let mut hdr = [0u8; 20];
        let n = (end - pos).min(hdr.len());
        file_read_exact(which, pos, &mut hdr[..n])?;
        let mut o = 0usize;
        let tag = rd_varint(&hdr[..n], &mut o)?;
        let (field, wt) = ((tag >> 3) as u32, (tag & 7) as u8);
        let len = match wt {
            0 => {
                rd_varint(&hdr[..n], &mut o)?;
                0
            }
            1 => 8,
            5 => 4,
            2 => rd_varint(&hdr[..n], &mut o)? as usize,
            _ => return None,
        };
        let body = pos + o;
        if body + len > end {
            return None;
        }
        if wt == 2 && field == path[depth] {
            if depth == 1 {
                return Some((body as u32, len as u32));
            }
            depth = 1;
            pos = body;
            end = body + len;
            continue;
        }
        pos = body + len;
    }
    None
}

/// A PbRead over stored file `which` from its start, in 512-byte blocks.
fn file_refill(which: u32) -> impl FnMut(&mut [u8]) -> usize {
    let mut off = 0usize;
    move |b: &mut [u8]| {
        // SAFETY: loop task, the request's own read of the stored file.
        let n = unsafe { lm_stored_read(which, off as u32, b.as_mut_ptr(), b.len()) };
        let n = n.max(0) as usize;
        off += n;
        n
    }
}

/// The stored files' layout, if they hold exactly the live map and topology (see the
/// section note); computed once per stored generation.
unsafe fn stored_layout() -> Option<FileLayout> {
    if let Some((gen, l)) = *addr_of!(LAYOUT) {
        if gen == STORE_GEN {
            return l;
        }
    }
    let l = stored_layout_check();
    *addr_of_mut!(LAYOUT) = Some((STORE_GEN, l));
    l
}

unsafe fn stored_layout_check() -> Option<FileLayout> {
    if (*addr_of!(MAP_META)).is_none() && FILES_ONLY {
        return stored_layout_files_only();
    }
    let (live_id, live_n) = (*addr_of!(MAP_META)).as_ref().map(|(id, n)| (id.clone(), *n))?;
    let size = usize::try_from(lm_stored_size(FILE_MAP)).ok()?;
    let mut block = [0u8; 512];
    let mut hash = 0x811c_9dc5u32;
    let (id, n) = decode_submit_map_streamed(BlockReader::new(&mut block, file_refill(FILE_MAP)), size, |_, _, led| {
        hash = pos_hash_led(hash, led);
        Ok(())
    })
    .ok()?;
    if id != live_id || n != live_n || hash != MAP_POS_HASH {
        return None;
    }
    let map = file_body(FILE_MAP, size, [ARM_SUBMIT_MAP, 1])?;
    let topo = match (*addr_of!(TOPO_DIGEST)).as_ref() {
        // A safe start loads no topology: topo.pb is served when it was made for this map.
        None if FILES_ONLY => topo_for_map(&live_id, &mut block),
        None => None,
        Some(live) => {
            let size = usize::try_from(lm_stored_size(FILE_TOPO)).ok()?;
            let d = submit_topology_digest(BlockReader::new(&mut block, file_refill(FILE_TOPO)), size).ok()?;
            if d != *live {
                return None;
            }
            Some(file_body(FILE_TOPO, size, [ARM_SUBMIT_TOPOLOGY, 1])?)
        }
    };
    Some(FileLayout { map, topo })
}

/// Safe start: the stored files' layout when map.pb decodes whole, and topo.pb with it when its
/// map_id is the map's (a topology made for another map is left out, as at boot).
unsafe fn stored_layout_files_only() -> Option<FileLayout> {
    let (id, _n) = stored_map_decodes()?;
    let size = usize::try_from(lm_stored_size(FILE_MAP)).ok()?;
    let map = file_body(FILE_MAP, size, [ARM_SUBMIT_MAP, 1])?;
    let mut block = [0u8; 512];
    Some(FileLayout { map, topo: topo_for_map(&id, &mut block) })
}

/// map.pb decodes whole: its map_id and LED count. Reads the file only (lm_stored_read).
unsafe fn stored_map_decodes() -> Option<(Str64, u32)> {
    let size = usize::try_from(lm_stored_size(FILE_MAP)).ok()?;
    let mut block = [0u8; 512];
    decode_submit_map_streamed(BlockReader::new(&mut block, file_refill(FILE_MAP)), size, |_, _, _| Ok(())).ok()
}

/// Whether the stored map.pb can be read back whole (main.cpp fs_map_restore checks before it
/// goes back to it: one that can't leaves the map in RAM playing, never a dark lamp). Touches no
/// player state, so main.cpp runs it without the player lock (the render plays on).
///
/// # Safety
/// Loop task only (the stored-file hooks); main.cpp closes the files after.
#[no_mangle]
pub unsafe extern "C" fn lm_stored_map_whole() -> bool {
    stored_map_decodes().is_some()
}

/// Host builds, for a test: stored file `which` holds `frame` (a save that kept the earlier
/// file while the player took a newer one).
///
/// # Safety
/// Single-threaded host tests only; `frame` points to `len` bytes.
#[cfg(feature = "host_store")]
#[no_mangle]
pub unsafe extern "C" fn lm_host_stored_keep(which: u32, frame: *const u8, len: usize) {
    host_file_keep(which, core::slice::from_raw_parts(frame, len));
}

/// topo.pb's body when it decodes and was made for map `id` (else None: left out).
unsafe fn topo_for_map(id: &Str64, block: &mut [u8; 512]) -> Option<(u32, u32)> {
    let tsize = usize::try_from(lm_stored_size(FILE_TOPO)).ok()?;
    let d = submit_topology_digest(BlockReader::new(block, file_refill(FILE_TOPO)), tsize).ok()?;
    if d.map_id != *id {
        return None;
    }
    file_body(FILE_TOPO, tsize, [ARM_SUBMIT_TOPOLOGY, 1])
}

/// Safe start: get_stored_map serves the stored files though the map isn't loaded
/// ([`FILES_ONLY`]). main.cpp, at boot, before the loop.
///
/// # Safety
/// Loop task (or setup), like the other store hooks.
#[no_mangle]
pub unsafe extern "C" fn lm_stored_files_only(on: bool) {
    *addr_of_mut!(FILES_ONLY) = on;
    *addr_of_mut!(LAYOUT) = None;
    *addr_of_mut!(FILES_META) = None;
    if !on {
        return;
    }
    let Ok(size) = usize::try_from(lm_stored_size(FILE_MAP)) else { return };
    let mut block = [0u8; 512];
    let mut hash = 0x811c_9dc5u32;
    if let Ok((id, n)) =
        decode_submit_map_streamed(BlockReader::new(&mut block, file_refill(FILE_MAP)), size, |_, _, led| {
            hash = pos_hash_led(hash, led);
            Ok(())
        })
    {
        *addr_of_mut!(FILES_META) = Some((id, n, hash));
    }
}

/// Length of a length-delimited field's header (tag + length varint) for `len` bytes.
fn ld_hdr_len(field: u32, len: usize) -> usize {
    varint_len(u64::from(field << 3)) + varint_len(len as u64)
}

/// get_stored_map served from the stored files (see the section note), called by main.cpp
/// OUTSIDE the player lock: the window reads flash. Everything it reads is written only by
/// the loop task's handlers, which run on this same task. Returns the encoded reply
/// (chunk or error), [`LM_STORED_RESIDENT`] (answer with the locked dump instead), or -2
/// if `out` is too small.
///
/// # Safety
/// Loop task only; `frame` and `out` valid for their lengths.
#[no_mangle]
pub unsafe extern "C" fn lm_stored_map_file(frame: *const u8, len: usize, out: *mut u8, out_cap: usize) -> i32 {
    let frame = core::slice::from_raw_parts(frame, len);
    let Some(CArm::GetStoredMap(req)) = client_arm(frame) else {
        return encode_reply(&upload_malformed(), out, out_cap);
    };
    let offset = req.offset().max(0) as usize;
    let max_len = (req.max_len().max(1) as usize).min(1024);
    // Safe start: the map isn't loaded, but map.pb is the lamp's map all the same.
    let files_only = (*addr_of!(MAP_META)).is_none() && FILES_ONLY && lm_stored_size(FILE_MAP) > 0;
    let led_count = match (*addr_of!(MAP_META)).as_ref() {
        Some((_, n)) => *n,
        None if files_only => u32::MAX, // (never resident: nothing is in RAM)
        None => return encode_reply(&dump_error("no_map", "no stored map to dump"), out, out_cap),
    };
    if let Err(e) = pull_check(offset, req.generation()) {
        return encode_reply(&e, out, out_cap);
    }
    let gen = STORE_GEN;
    let Some(layout) = stored_layout() else {
        return if led_count as usize <= fx_cap() {
            LM_STORED_RESIDENT
        } else {
            encode_reply(&map_unreadable(), out, out_cap)
        };
    };
    // The bundle: [map hdr][OutputMap from map.pb][topology hdr][Topology from topo.pb]
    // [groups hdr][LedGroups from groups.pb].
    let (g_off, g_len) = GROUPS_BODY;
    let parts: [(u32, u32, u32, bool); 3] = [
        (1, layout.map.0, layout.map.1, true),
        (2, layout.topo.map_or(0, |t| t.0), layout.topo.map_or(0, |t| t.1), layout.topo.is_some()),
        (3, g_off, g_len, HAS_GROUPS),
    ];
    let total: usize =
        parts.iter().filter(|p| p.3).map(|&(f, _, l, _)| ld_hdr_len(f, l as usize) + l as usize).sum();
    let mut chunk = [0u8; 1024];
    let end = (offset + max_len).min(total);
    let mut w = 0usize; // bytes of the window written
    let mut pos = 0usize; // bundle offset of the current part
    for &(field, off, plen, present) in parts.iter() {
        if !present {
            continue;
        }
        let plen = plen as usize;
        let mut hdr = [0u8; 12];
        let mut hn = 0usize;
        wr_varint(&mut hdr, &mut hn, u64::from(field << 3 | 2));
        wr_varint(&mut hdr, &mut hn, plen as u64);
        // The header bytes in the window.
        let (lo, hi) = (pos.max(offset), (pos + hn).min(end));
        if lo < hi {
            chunk[w..w + (hi - lo)].copy_from_slice(&hdr[lo - pos..hi - pos]);
            w += hi - lo;
        }
        pos += hn;
        // The body bytes in the window, from the file.
        let (lo, hi) = (pos.max(offset), (pos + plen).min(end));
        if lo < hi {
            let dst = &mut chunk[w..w + (hi - lo)];
            let src = off as usize + (lo - pos);
            let ok = match field {
                1 => file_read_exact(FILE_MAP, src, dst),
                2 => file_read_exact(FILE_TOPO, src, dst),
                _ => {
                    let n = lm_groups_read(src as u32, dst.as_mut_ptr(), dst.len());
                    (n >= 0 && n as usize == dst.len()).then_some(())
                }
            };
            if ok.is_none() {
                return encode_reply(&map_unreadable(), out, out_cap);
            }
            w += hi - lo;
        }
        pos += plen;
    }
    if STORE_GEN != gen {
        return encode_reply(
            &dump_error("map_changed", "the stored map changed during the download: start again"),
            out,
            out_cap,
        );
    }
    encode_chunk(
        total,
        offset,
        &chunk[..w],
        layout.topo.is_some(),
        HAS_GROUPS,
        if HAS_GROUPS { GROUPS_HASH } else { 0 },
        out,
        out_cap,
    )
}

/// Bytes a base-128 varint of `v` occupies.
fn varint_len(mut v: u64) -> usize {
    let mut n = 1;
    while v >= 0x80 {
        v >>= 7;
        n += 1;
    }
    n
}

/// Write `v` as a base-128 varint into `buf[*p..]`, advancing `*p`.
fn wr_varint(buf: &mut [u8], p: &mut usize, mut v: u64) {
    while v >= 0x80 {
        buf[*p] = (v as u8) | 0x80;
        *p += 1;
        v >>= 7;
    }
    buf[*p] = v as u8;
    *p += 1;
}

fn dump_error(code: &str, message: &str) -> pb::ServerMessage {
    let mut e = pb::Error::default();
    let _ = e.r#code.push_str(code);
    let _ = e.r#message.push_str(message);
    pb::ServerMessage { r#msg: Some(pb::ServerMessage_::Msg::Error(e)) }
}

/// The oneof arm (first-tag field number) of a protocol envelope, or -1 if it
/// can't be read. Lets the C app classify a frame without a full protobuf
/// decode — e.g. a request as submit_map (13) / submit_topology (16) and a
/// reply as result_ready (8) — so it can persist only successful uploads.
///
/// # Safety
/// `data` must point to `len` readable bytes.
#[no_mangle]
pub unsafe extern "C" fn lm_envelope_arm(data: *const u8, len: usize) -> i32 {
    if data.is_null() || len == 0 {
        return -1;
    }
    let s = core::slice::from_raw_parts(data, len);
    envelope_arm(s).map(|a| a as i32).unwrap_or(-1)
}

/// Header fields of one sharded-upload window, filled by [`lm_parse_upload_chunk`].
/// `payload_off`/`payload_len` locate the window's bytes WITHIN the frame the
/// caller passed, so the transport copies `data[payload_off .. +payload_len]`
/// into its reassembly buffer without this layer owning any storage.
#[repr(C)]
pub struct LmUploadChunk {
    pub upload_id: u32,
    pub seq: u32,
    pub payload_off: u32,
    pub payload_len: u32,
    pub kind: u32, // 0 = MAP (submit_map), 1 = TOPOLOGY (submit_topology)
    pub last: u8,
    pub total: u32, // the whole frame's length (first window; 0 = not sent)
}

/// Parse a `ClientMessage{upload_chunk}` frame into `out` without decoding the
/// (bytes-capped) generated bindings. Returns: 1 = parsed an upload_chunk (out
/// filled); 0 = a well-formed frame that is NOT an upload_chunk (handle it as an
/// ordinary message); -1 = bad args; -2 = malformed frame.
///
/// # Safety
/// `data` must point to `len` readable bytes; `out` must be a valid pointer.
#[no_mangle]
pub unsafe extern "C" fn lm_parse_upload_chunk(
    data: *const u8,
    len: usize,
    out: *mut LmUploadChunk,
) -> i32 {
    if data.is_null() || out.is_null() || len == 0 {
        return -1;
    }
    let frame = core::slice::from_raw_parts(data, len);
    match parse_upload_chunk(frame) {
        Ok(Some(v)) => {
            // payload is a sub-slice of `frame`; recover its offset by address.
            let off = (v.payload.as_ptr() as usize).wrapping_sub(frame.as_ptr() as usize);
            *out = LmUploadChunk {
                upload_id: v.upload_id,
                seq: v.seq,
                payload_off: off as u32,
                payload_len: v.payload.len() as u32,
                kind: v.kind,
                last: v.last as u8,
                total: v.total,
            };
            1
        }
        Ok(None) => 0,
        Err(_) => -2,
    }
}

/// Encode a `ServerMessage{chunk_ack{upload_id, seq}}` reply into `out`. Returns
/// the encoded length, or -2 if it doesn't fit (a firmware bug — ChunkAck is two
/// varints). The transport sends this after each non-final window so the browser
/// flushes one small TLS record per send.
///
/// # Safety
/// `out` must point to `out_cap` writable bytes.
#[no_mangle]
pub unsafe extern "C" fn lm_encode_chunk_ack(
    upload_id: u32,
    seq: u32,
    out: *mut u8,
    out_cap: usize,
) -> i32 {
    if out.is_null() {
        return -1;
    }
    let m = pb::ChunkAck {
        r#upload_id,
        r#seq,
    };
    let reply = pb::ServerMessage { r#msg: Some(pb::ServerMessage_::Msg::ChunkAck(m)) };
    encode_reply(&reply, out, out_cap)
}

/// Encode the `error{effect_too_large}` reply to an effect upload that outgrew this
/// player's buffer mid-way (the transport's reassembly cap): the client's waiter fails at
/// once instead of waiting on a window the device dropped. Returns the encoded length,
/// or -2 if it doesn't fit.
///
/// # Safety
/// `out` must point to `out_cap` writable bytes.
#[no_mangle]
pub unsafe extern "C" fn lm_encode_effect_too_large(out: *mut u8, out_cap: usize) -> i32 {
    if out.is_null() {
        return -1;
    }
    encode_reply(&fx_error("effect_too_large", "fxb exceeds this player's effect buffer"), out, out_cap)
}

/// Encode the refusal of an effect upload the player has no room to take in right now
/// (its reassembly buffer could not be allocated): `upload_busy`, answered on the first
/// window so the client hears it at once instead of waiting out its timeout.
/// Returns the encoded length, -1 bad args, -2 out_cap too small.
///
/// # Safety
/// `out` must point to `out_cap` writable bytes.
#[no_mangle]
pub unsafe extern "C" fn lm_encode_upload_busy(out: *mut u8, out_cap: usize) -> i32 {
    if out.is_null() {
        return -1;
    }
    encode_reply(
        &fx_error("upload_busy", "the lamp could not take this effect now; it keeps the one it plays"),
        out,
        out_cap,
    )
}

/// Refill callback for [`lm_decode_upload_stream`]: fill up to `cap` bytes at
/// `buf` from the caller's source (a LittleFS read), returning the count, or 0
/// at EOF. Not called again after it returns 0 until a `rewind`.
pub type LmRefill = extern "C" fn(ctx: *mut c_void, buf: *mut u8, cap: usize) -> usize;

/// Rewind callback for [`lm_decode_upload_stream`]: reset the caller's source so
/// the next `refill` returns the frame's first byte again (a LittleFS seek to 0).
pub type LmRewind = extern "C" fn(ctx: *mut c_void);

/// Decode a reassembled upload frame that the caller streams in block-by-block
/// via `refill` — so a whole ~15 KB submit_map is never resident (the C6 keeps
/// it on flash, not in a big static buffer). `arm` selects the decoder
/// (ARM_SUBMIT_MAP / ARM_SUBMIT_TOPOLOGY); `total_len` is the frame's exact byte
/// length. A topology is read twice (count, then exact-size fill), with
/// `rewind` between the passes; a map is read once. Populates MAP/TOPO exactly
/// like the in-RAM path and returns the encoded reply (result_ready / error) in
/// `out`.
///
/// # Safety
/// `refill` must write ≤ `cap` bytes; `out` must point to `out_cap` bytes.
#[no_mangle]
pub unsafe extern "C" fn lm_decode_upload_stream(
    arm: i32,
    refill: LmRefill,
    rewind: LmRewind,
    ctx: *mut c_void,
    total_len: usize,
    out: *mut u8,
    out_cap: usize,
) -> i32 {
    if out.is_null() {
        return -1;
    }
    let mut block = [0u8; 512];
    // Host builds keep the frame as main.cpp keeps the upload file (host_store).
    #[cfg(feature = "host_store")]
    let tee_pos = core::cell::Cell::new(0usize);
    #[cfg(feature = "host_store")]
    {
        HOST_TEE_LEN = 0;
    }
    let reader = BlockReader::new(&mut block, |b: &mut [u8]| {
        let n = refill(ctx, b.as_mut_ptr(), b.len());
        #[cfg(feature = "host_store")]
        {
            // The topology decode reads the frame twice: keep the bytes past the copy.
            let got = n.min(b.len());
            for (k, &v) in b[..got].iter().enumerate() {
                let at = tee_pos.get() + k;
                if at == HOST_TEE_LEN && at < HOST_FILE_CAP {
                    (*addr_of_mut!(HOST_TEE))[at] = v;
                    HOST_TEE_LEN += 1;
                }
            }
            tee_pos.set(tee_pos.get() + got);
        }
        n
    });
    let reply = match arm as u32 {
        ARM_SUBMIT_MAP => handle_map_upload(reader, total_len),
        ARM_SUBMIT_TOPOLOGY => handle_topology_upload(
            reader,
            |r: &mut BlockReader<_>| {
                rewind(ctx);
                #[cfg(feature = "host_store")]
                {
                    tee_pos.set(0);
                }
                r.reset();
            },
            total_len,
        ),
        _ => upload_malformed(),
    };
    #[cfg(feature = "host_store")]
    if !RESTORING {
        let tee = &(*addr_of!(HOST_TEE))[..HOST_TEE_LEN];
        if HOST_TEE_LEN == total_len {
            host_files_after_upload(arm as u32, tee, &reply);
        } else if matches!(reply.r#msg, Some(pb::ServerMessage_::Msg::ResultReady(_))) {
            // Too big for the host's file: none (a failed write).
            let w = if arm as u32 == ARM_SUBMIT_MAP { FILE_MAP } else { FILE_TOPO };
            (*addr_of_mut!(HOST_FILE_LEN))[w as usize] = None;
        }
    }
    encode_reply(&reply, out, out_cap)
}

/// Host builds: set while lm_restore_stored reads a stored file back (it is the file, not an
/// upload to keep).
#[cfg(feature = "host_store")]
static mut RESTORING: bool = false;

/// Go back to the stored map (`arm` ARM_SUBMIT_MAP) or topology (ARM_SUBMIT_TOPOLOGY) after
/// an upload the flash didn't take (main.cpp fs_map_reload), so the lamp plays what it has
/// stored, as after a restart. The file is streamed through `refill` like a live upload (the
/// render keeps playing between blocks; the effect is not restarted). main.cpp checks the map
/// reads back whole first (lm_stored_map_whole). The decode's reply, as lm_decode_upload_stream.
///
/// # Safety
/// As lm_decode_upload_stream; `rewind` must put `ctx` back at the frame's first byte.
#[no_mangle]
pub unsafe extern "C" fn lm_restore_stored(
    arm: i32,
    refill: LmRefill,
    rewind: LmRewind,
    ctx: *mut c_void,
    total_len: usize,
    out: *mut u8,
    out_cap: usize,
) -> i32 {
    #[cfg(feature = "host_store")]
    {
        RESTORING = true;
    }
    let n = lm_decode_upload_stream(arm, refill, rewind, ctx, total_len, out, out_cap);
    #[cfg(feature = "host_store")]
    {
        RESTORING = false;
    }
    n
}

/// No stored map to go back to (lm_restore_stored's case with no file): the lamp has no map,
/// topology or groups, exactly as after a restart without one. The effect keeps running.
///
/// # Safety
/// Loop task only, under the player lock.
#[no_mangle]
pub unsafe extern "C" fn lm_map_forget() {
    groups_forget();
    gm::groups_changed();
    reset_topo_cache();
    arena_mut().reset();
    mapped_store().fill(0);
    for p in pos_store().iter_mut() {
        *p = [F24::ZERO; 3];
    }
    *addr_of_mut!(MAP_META) = None;
    MAP_POS_HASH = 0;
    MAP_SAME = false;
    FX_MEMO_DIRTY = true;
    FX_UV_READY = false;
    FX_ROOM_READY = false;
    player().map_forgotten();
    store_changed();
}

/// No stored topology to go back to: the map plays without one, as after a restart.
///
/// # Safety
/// Loop task only, under the player lock.
#[no_mangle]
pub unsafe extern "C" fn lm_topology_forget() {
    reset_topo_cache();
    arena_mut().reset();
}

// -- effects protocol dispatch (submit_effect / set_effect / set_uniforms /
//    get_effect_uniforms) -----------------------------------------------------
//
// These read the frame IN PLACE through pbview views (client_arm), so a full
// `.fxb` (up to FX_MAX_BYTES) and any number of uniform slots go straight from
// the RX buffer into the fixed statics the VM already owns — no by-value
// envelope, and none of the firmware micropb profile's capacity stubs.

/// ClientMessage oneof field numbers for the effect arms.
const ARM_SUBMIT_EFFECT: u32 = 21;
const ARM_SET_EFFECT: u32 = 22;
const ARM_SET_UNIFORMS: u32 = 23;
const ARM_GET_EFFECT_UNIFORMS: u32 = 24;
const ARM_SET_PERF: u32 = 25;
const ARM_GET_PERF_REPORT: u32 = 26;
const ARM_SET_TEXTURE: u32 = 28;
const ARM_SET_JIT: u32 = 32;
const ARM_SET_FX_STATE: u32 = 102;
const ARM_SET_TOPIC: u32 = 170;

/// Row `k` of this fixture's member records (member_record.rs; DEVICE_LOG_MEMBER) into
/// `out` (40 bytes): IDENT, VERSION, the program on each deck and the driver, then each topic
/// an effect here subscribes to. The mesh's rows follow (mesh_ffi.rs `ns_mesh_member_row`).
/// Returns 1 with a row written, 0 past the last. `caps` adds the C++'s capability bits
/// (mesh on, a P4) to what the player knows (an IMU running, a driver, decks, topics).
///
/// # Safety
/// Loop task (the devlog server). `name`/`version` point at their lengths; `out` at 40 bytes.
#[no_mangle]
pub unsafe extern "C" fn lm_member_row(
    k: u32,
    name: *const u8,
    name_len: u32,
    version: *const u8,
    version_len: u32,
    leds: u32,
    firmware: u32,
    caps: u32,
    out: *mut u8,
) -> u32 {
    use member_record as mr;
    if out.is_null() {
        return 0;
    }
    let bytes = |p: *const u8, n: u32| if p.is_null() { &[][..] } else { core::slice::from_raw_parts(p, n as usize) };
    let mut drv_name = [0u8; 32];
    let drv = driver_ffi::program(&mut drv_name);
    let rec = match k {
        0 => {
            let mut c = caps as u8 | mr::CAP_DECKS | mr::CAP_TOPICS;
            if sensor_ffi::running_snapshot().is_some() {
                c |= mr::CAP_IMU;
            }
            if drv.is_some() {
                c |= mr::CAP_DRIVER;
            }
            Some(mr::ident(c, leds.min(u32::from(u16::MAX)) as u16, firmware, bytes(name, name_len)))
        }
        1 => Some(mr::version(bytes(version, version_len))),
        _ => {
            let mix = (FX_XF_POS.clamp(0.0, 1.0) * 255.0 + 0.5) as u8;
            let mut i = k as usize - 2;
            let mut row = None;
            for d in [DECK_A_IDX, DECK_B_IDX] {
                let Some(p) = deck(d).filter(|&p| (*p).loaded()) else { continue };
                if i == 0 {
                    let slot = if d == DECK_A_IDX { mr::SLOT_DECK_A } else { mr::SLOT_DECK_B };
                    row = Some(mr::program(slot, (*p).renders(), mix, (*p).hash, (*p).effect_id().as_bytes()));
                    break;
                }
                i -= 1;
            }
            if row.is_none() {
                if let Some((n, hash)) = drv {
                    if i == 0 {
                        row = Some(mr::program(mr::SLOT_DRIVER, true, 0, hash, &drv_name[..n as usize]));
                    } else {
                        i -= 1;
                    }
                }
            }
            if row.is_none() {
                row = sched_ffi::member_rules(&mut i);
            }
            if row.is_none() {
                row = uniform_pool::subscription(i).map(|s| {
                    mr::topic(&mr::Topic {
                        role: mr::ROLE_SUBSCRIBED,
                        width: s.width,
                        flags: s.decks << 4,
                        origin: s.origin,
                        age_ms: s.age_us.map(|a| (a / 1000).min(i64::from(u32::MAX - 1)) as u32),
                        name: &s.name[..s.name_len as usize],
                        ..mr::Topic::default()
                    })
                });
            }
            row
        }
    };
    match rec {
        Some(r) => {
            core::ptr::copy_nonoverlapping(r.as_ptr(), out, mr::SIZE);
            1
        }
        None => 0,
    }
}
const ARM_LIST_EFFECTS: u32 = 36;
const ARM_SAVE_KEYPOINT: u32 = 40;
const ARM_DELETE_KEYPOINT: u32 = 41;
const ARM_LIST_KEYPOINTS: u32 = 42;
const ARM_GET_KEYPOINT: u32 = 43;
const ARM_BLEND_KEYPOINTS: u32 = 44;
const ARM_GET_TLS_INFO: u32 = 45;
const ARM_GET_STORAGE: u32 = 174;
const ARM_RESET_STORAGE: u32 = 177;
const ARM_SET_FPS: u32 = 46;
const ARM_GET_SENSORS: u32 = 48;
const ARM_CALIBRATE_SENSORS: u32 = 49;
const ARM_SCAN_I2C: u32 = 50;
const ARM_SUBMIT_DRIVER: u32 = 51;
const ARM_REMOVE_DRIVER: u32 = 52;
const ARM_GET_DRIVER_STATE: u32 = 53;
const ARM_DRIVER_BLOB: u32 = 160;
const ARM_SET_SENSOR_MOUNT: u32 = 54;
const ARM_SET_CAPTURE_PROFILE: u32 = 55;
const ARM_GET_CAPTURE_PROFILE: u32 = 56;
const ARM_SET_WIFI_POLICY: u32 = 90;
const ARM_GET_WIFI_POLICY: u32 = 91;

/// The protocol features this firmware serves: welcome.features and the agent
/// manifest's protocol.features (/.well-known/splanc.json), so a client needn't
/// infer them from fw_version.
// The host player (`lm_host_player`) lists its own set instead.
#[cfg_attr(lm_host_player, allow(unused_macros))]
macro_rules! features {
    ($($extra:literal),*) => { &[
        "effects",
        "perf",
        "textures",
        "stored_map",
        "uniform_commit",
        "list_effects",
        "fixture_pose",
        "time_base",
        "decks",
        "crossfade",
        "keypoints",
        "tls_info",
        "fps",
        "sensors",
        "drivers",
        // driver_blob + the uart_* / blob_* driver intrinsics (docs/design/sensor-core.md §8.3).
        "driver_blob",
        "imu_extrinsic",
        "capture_profile",
        "ota",
        "group_capture",
        "texture_ack",
        "wifi_policy",
        "control_ack",
        "fx_debug",
        // Live moves (seq'd, commit:false set_uniforms) are acked without waiting
        // for the render frame and applied at the next frame boundary
        // (lm_live_post): a client may keep more than one batch in flight.
        "live_mailbox",
        // Kiosk mode (get_kiosk_status / set_kiosk_config / kiosk_unlock, the
        // kiosk_status push, Error "kiosk_locked"): docs/design/kiosk-mode.md.
        "kiosk",
        // Kiosk v2 (docs/design/kiosk-mode.md "Visitors"): the guest pass
        // (kiosk_visitor_hello, Error "kiosk_pass_required" / "kiosk_bad_pass"), the
        // kiosk effects ("kiosk_not_allowed"), the visitor's scratch effect wiped after the
        // crossfade back to the show, loop_control{resume} from a visitor, the advertisement's
        // kiosk marker, and (mesh players) a visitor's mesh_send to the kiosk's group.
        "kiosk_pass",
        // Scheduled changes: set_uniforms / set_effect / set_crossfade /
        // set_brightness apply_at_ms on the shared time base (lm_sched_apply).
        "apply_at",
        // Hue code v2 phase 2: start_mapping syncPattern "stagger_pilot" runs the
        // staggered pilot (docs/design/hue-code-v2.md). The render loop walks LEDs
        // in order, so pattern_color's memoised stagger_next walk is amortised.
        "hue_stagger_pilot",
        // The effect store (submit_effect{store}, list / load / delete_stored_effect):
        // docs/design/effect-store.md.
        "effect_store",
        // get_storage: how full littlefs is (main.cpp measures it after each write).
        "storage",
        // reset_storage: clear a storage that couldn't be read at boot (fs_mount.h).
        "storage_reset",
        // get_saved_looks / remove_saved_looks (look_cleanup.h), and a save refused for room
        // answers keypoint_no_space.
        "look_cleanup",
        // Rolling stride (docs/design/rolling-stride.md): start_mapping
        // strideMode "rolling" masks with stride_lit_rolling at the ABSOLUTE
        // pattern frame, which main.cpp passes to lm_pattern_color.
        "stride_rolling",
        // Lamp power (docs/design/lamp-power.md): set_power / get_power /
        // set_power_config, power_state pushes, submit_effect power_slot, the
        // driver GPIO intrinsics and trigger uniforms.
        "power",
        // The wall clock (docs/design/wall-clock.md): set_wall_clock / get_clock ->
        // clock_state, a POSIX TZ zone, kept across soft resets.
        "wall_clock",
        // Network time (D-561): set_clock_config.ntp_*, clock_state.ntp. The netstack
        // C6 runs its own SNTP client; the P4 runs esp_sntp on Ethernet.
        "sntp",
        // A hardware RTC on the sensor bus (DS3231 / PCF8563 / RV-3028, rtc_ffi.rs):
        // set_clock_config.rtc_*, clock_state.rtc, set_wall_clock.write_rtc. The
        // feature says the firmware drives one; clock_state.rtc.present says one is fitted.
        "rtc",
        // Wall-clock schedules (docs/design/schedule.md): set / delete / get_schedule ->
        // schedule_state, sunrise / sunset from set_clock_config's location.
        "schedule",
        // Loop mode (docs/design/loop-mode.md): set / delete / get_loops, loop_control ->
        // loop_state, a schedule rule's loop action. The app shows its loop screens only
        // to players that say so.
        "loop",
        // set_crossfade{duration_ms, curve}: a glide the device advances every frame
        // (sched_ffi::start_xf_ramp), on the shared time base with apply_at_ms.
        "xf_ramp",
        // set_uniforms{effect_id}: values for that effect only; a scheduled one due with
        // a staged load (a mesh share's timed switch) lands right after it.
        "fx_values_for",
        // LED groups (docs/design/led-groups.md): submit_groups stores a fixture's
        // groups next to its map; get_stored_map echoes them (MappingBundle.groups,
        // StoredMapChunk.has_groups / groups_hash).
        "led_groups",
        // ...and links effects that query them: submit_module stores a group module and
        // binds it to the loaded decks; format-6 cores link on load (gm.rs).
        "fx_link",
        // The device log (docs/design/device-log.md): get_device_log -> device_log, the
        // retained log text and the wss session-close records + counters, answered by the
        // firmware's C++ (devlog.h) ahead of this core.
        "device_log",
        // The brightness a user set outlives a restart, and set_brightness{commit: false} is
        // only for now (kept_brightness.rs): the app leaves the level to such a lamp.
        "brightness_kept",
        // The biggest `.fxb` this player holds (FX_MAX_BYTES, led_caps.bzl): the app
        // refuses a bigger effect before uploading it instead of learning it from the
        // device (web/src/fx/groupLink.ts maxEffectBytesFor).
        FX_MAX_FEATURE,
        $($extra),*
    ] };
}

#[cfg(not(any(lm_ota_inapp, lm_mesh, lm_host_player)))]
pub const FEATURES: &[&str] = features!();
/// The C6 players carry the mesh (off by default; mesh_ffi.rs) and answer its arms
/// (`mesh_send` / `get_mesh` -> `mesh`, mesh M5; mesh_gw.rs): the app shows its mesh UI only
/// to players that say so. Players without it (the P4, the C3, firmware before the mesh)
/// answer those arms with an error. "mesh_cue": a gateway takes `mesh_send{hold}` (an
/// effect share's fetch alone, nothing loads) and `mesh_send{apply_at_ms}` (the switch at
/// the caller's show-clock time), mesh_blob.rs; older gateways ignore both fields.
/// "fx_hold": submit_effect{hold}, then a set_effect naming it loads it on that
/// set_effect's frame (lm_fx_hold; the C6 netstack's dispatch, main.cpp).
/// "mesh_store": a gateway shares `mesh_send{inner: submit_effect{store}}` into every
/// target's effect store (mesh_blob.rs, docs/design/loop-mode.md "On a mesh"), and a
/// member answers a refusal with its store code; older gateways load it on a deck instead.
/// "mesh_invite": a gateway takes `mesh_admin.nearby` / `.invite` and lists
/// `MeshState.nearby` (docs/design/mesh-discovery-invite.md).
/// "mesh_topics": topics and the agent's mesh tools (docs/design/mesh-messaging.md §5): the
/// device log's DEVICE_LOG_MEMBER records, `set_topic` (also relayed), and a gateway shares
/// `mesh_send{inner: submit_driver}` to the named members.
/// "mesh_scenes": scenes (docs/design/mesh-messaging.md §4, scene_ffi.rs): `store_scene`,
/// `cue_scene` (both also relayed), `get_scenes`, a schedule rule's / loop entry's scene, and
/// a gateway's catch-up sends a joining member the cued scene.
/// "mesh_way_out": six short power-ons let the connected app take it out of a mesh whose
/// administrator is gone (power_rhythm_core.h, `MeshState.way_out_s`).
#[cfg(all(lm_mesh, not(lm_ota_inapp)))]
pub const FEATURES: &[&str] =
    features!("mesh", "mesh_cue", "fx_hold", "mesh_store", "mesh_invite", "mesh_topics", "mesh_scenes", "mesh_way_out");
/// The ESP32-P4 player (docs/design/p4-c6-split.md §5.1) takes its update in the app
/// itself, through the C6 front end: no restart into a loader before the transfer.
///
/// It also runs wide effects ("fx_wide"): 512 state and uniform slots (`.fxb` format
/// 3) and up to 16 KiB of bytecode (led_caps.bzl), so a host compiles for it with
/// fx_compiler `Limits::WIDE`. The C6 keeps 128 / 4 KiB and doesn't say it.
/// Not "ota_pipeline" (several OTA chunks in flight): its front end is back on the
/// players' 4 KB TCP receive window, where chunks in flight just queue.
/// "ota_deflate": it inflates compressed chunks (ota_chunk.inflated_len; the ROM's tinfl).
/// "tls_rx16k": it takes incoming TLS records up to 16 KB (desk D-889; a bigger record than
/// 6 KB used to close the connection), so a client may let its socket coalesce queued
/// messages, e.g. keep several OTA chunks in flight (web otaUpdate.ts). The TLS is its C6
/// front end's (the P4 image carries that image), whose heap holds a 16 KB record's buffer.
/// The C6 players take records up to 16 KB too, but only while their heap has a ~16.7 KB
/// block, which today it doesn't (largest block ~14-15 KB, HITL loaded_tls): they don't say it.
#[cfg(lm_ota_inapp)]
pub const FEATURES: &[&str] = features!("ota_inapp", "fx_wide", "ota_deflate", "tls_rx16k");
#[cfg(lm_ota_inapp)]
const _: () = assert!(
    ledmapper_fx_vm::MAX_UNIFORM_SLOTS == 512 && ledmapper_fx_vm::MAX_STATE == 512 && FX_MAX_BYTES >= 16 * 1024,
    "the P4 says fx_wide: its VM must be built with fx_wide and its effect buffer 16 KiB"
);
/// The desktop host player (`//pi/player_rs:player_host --engine firmware`, via
/// `:player_ffi_host_player`) runs this effects layer over network LED outputs.
/// Its render loop (pi/player_rs/src/firmware_fx.rs) serves what it calls into:
/// effects + decks + crossfade + keypoints + textures, the stored map, the
/// pattern / counting probe, time_base and apply_at. The loop task's services
/// (power, kiosk, schedules, the wall clock, the effect store, the FX debugger,
/// the live mailbox) have no driver there, so they are not advertised.
#[cfg(lm_host_player)]
pub const FEATURES: &[&str] = &[
    "effects",
    "perf",
    "textures",
    "stored_map",
    "uniform_commit",
    "list_effects",
    "fixture_pose",
    "time_base",
    "decks",
    "crossfade",
    "keypoints",
    "tls_info",
    "fps",
    "sensors",
    "drivers",
    "driver_blob",
    "imu_extrinsic",
    "capture_profile",
    "ota",
    "group_capture",
    "texture_ack",
    "wifi_policy",
    "control_ack",
    "apply_at",
    "hue_stagger_pilot",
    "stride_rolling",
    // LED groups: kept in RAM here (host_store), echoed in get_stored_map; group
    // modules kept in RAM too and linked (gm.rs).
    "led_groups",
    "fx_link",
    "brightness_kept",
    FX_MAX_FEATURE,
];

/// Read a base-128 varint at `buf[*o..]`, advancing `*o`. None on truncation.
/// (The set_texture RLE payload's run lengths; protobuf fields go through
/// pbview.)
fn rd_varint(buf: &[u8], o: &mut usize) -> Option<u64> {
    let mut val: u64 = 0;
    let mut shift = 0u32;
    while *o < buf.len() {
        let b = buf[*o];
        *o += 1;
        val |= u64::from(b & 0x7f) << shift;
        if b & 0x80 == 0 {
            return Some(val);
        }
        shift += 7;
        if shift >= 64 {
            return None;
        }
    }
    None
}

/// submit_effect: read fxb + activate + deck from the frame in place, load it
/// onto the deck, and (optionally) activate. Reply result_ready(effect_id) or
/// error(bad_fxb / effect_too_large).
unsafe fn handle_submit_effect(frame: &[u8]) -> pb::ServerMessage {
    effect_store::LAST_WAS_STORE = false;
    let Some(CArm::SubmitEffect(m)) = client_arm(frame) else {
        return fx_error("bad_fxb", "submit_effect is malformed");
    };
    // store: true keeps it in the effect store instead (no deck changes).
    if m.store() {
        return effect_store::handle_store(&m);
    }
    let fxb = pbview::has_field(m.as_bytes(), pv::SubmitEffectView::FIELD_FXB).then(|| m.fxb());
    let id0 = if pbview::has_field(m.as_bytes(), pv::SubmitEffectView::FIELD_EFFECT_ID) { m.effect_id() } else { "" };
    // A transition effect (power_slot): stored, not loaded (power_ffi.rs).
    if let Some(r) = power_ffi::intercept_submit(m.power_slot(), id0, fxb) {
        FX_LAST_DECK = DECK_B_IDX as u32; // never persisted as the show
        return match r {
            Ok(()) => {
                let mut rr = pb::ResultReady::default();
                let _ = rr.r#map_id.push_str(id0);
                pb::ServerMessage { r#msg: Some(pb::ServerMessage_::Msg::ResultReady(rr)) }
            }
            Err("bad_fxb") => fx_error("bad_fxb", "fxb failed to parse"),
            Err("effect_too_large") => fx_error("effect_too_large", "fxb exceeds this player's effect buffer"),
            Err(why) => fx_error("bad_fxb", why),
        };
    }
    // The replay of a stored transition frame: onto deck B, playing.
    let loading = power_ffi::loading();
    let d = if loading { DECK_B_IDX } else { deck_index(m.deck()) };
    submit_effect_view(&m, d, m.activate() || loading)
}

/// The submit_effect load: `m`'s fxb onto deck `d`, activated or parked. Also how
/// a stored effect loads (effect_store.rs, its own frame with the request's deck).
unsafe fn submit_effect_view(m: &pv::SubmitEffectView<'_>, d: usize, activate: bool) -> pb::ServerMessage {
    let d = deck_or_cut(d);
    let fxb = pbview::has_field(m.as_bytes(), pv::SubmitEffectView::FIELD_FXB).then(|| m.fxb());
    FX_LAST_DECK = d as u32;
    let Some(fxb) = fxb else {
        return fx_error("bad_fxb", "submit_effect without fxb");
    };
    match fx_load(d, fxb) {
        Ok(()) => {}
        Err(FxLoadError::TooLarge) => {
            return fx_error("effect_too_large", "fxb exceeds this player's effect buffer")
        }
        Err(FxLoadError::ArenaFull) => {
            return fx_error("effect_too_large", "the two decks' buffers exceed the 24 KB fx arena")
        }
        Err(FxLoadError::Bad) => return fx_error("bad_fxb", "fxb failed to parse"),
    }
    // activate=true takes over rendering now; false parks it (loaded + valid,
    // set_effect can activate later).
    fx_set_active(d, activate);
    if power_ffi::loading() {
        power_ffi::note_load(true);
    }
    let mut r = pb::ResultReady::default();
    // effect_id echoes back so the app can correlate the ack; also latch it (the
    // deck's keypoints live under it; deck A's pins the PerfReport identity).
    let id = if pbview::has_field(m.as_bytes(), pv::SubmitEffectView::FIELD_EFFECT_ID) {
        m.effect_id()
    } else {
        ""
    };
    let _ = r.r#map_id.push_str(id);
    if let Some(p) = deck(d) {
        let n = id.len().min((*p).id.len());
        (*p).id[..n].copy_from_slice(&id.as_bytes()[..n]);
        (*p).id_len = n;
    }
    pb::ServerMessage { r#msg: Some(pb::ServerMessage_::Msg::ResultReady(r)) }
}

// SetTexture.format values (mirror the .proto / web encoder / td_ledmapper).
const TEX_RGB888: u64 = 0;
const TEX_RGB565: u64 = 1;
const TEX_RGB332: u64 = 2;
const TEX_GRAY8: u64 = 3;
const TEX_INDEXED8: u64 = 4;
const TEX_GRAY4: u64 = 5; // 4 bits/texel, 2 texels/byte (low nibble = even texel)
const TEX_MONO: u64 = 6; // 1 bit/texel, 8 texels/byte (bit i&7 = texel i, LSB first)
const TEX_PAL_MAX: usize = 256;

/// Packed length in bytes of a frame of `n` texels. Sub-byte formats round up
/// (matches the host `Format::packed_len` and the web codec).
fn tex_packed_len(format: u64, n: usize) -> usize {
    match format {
        TEX_RGB888 => n * 3,
        TEX_RGB565 => n * 2,
        TEX_GRAY4 => n.div_ceil(2),
        TEX_MONO => n.div_ceil(8),
        _ => n, // RGB332 / GRAY8 / INDEXED8
    }
}

/// The packed bytes an 8-bit channel value (`i`, meaning colour `i/255`) stores
/// as for component precision `comp` — for every byte value, cached and rebuilt
/// only when `comp` changes (a texture's comp is fixed per effect). The C6 has no
/// FPU, so decoding a texture channel via this table (a load + copy) instead of a
/// per-texel software-float dequant+requantize is the streaming decoder's biggest
/// per-texel win. Works for ANY comp — f32 OR a narrow fixed8/fixed16 arena — so
/// a `texture … : fixed8` decodes with zero per-texel float too. Serves
/// gray8/rgb888 directly and gray4/mono by scaling their level onto the 0..255
/// index. Each entry holds up to 4 bytes; callers copy `comp_bytes(comp)` of it.
fn tex_comp_lut8(comp: u8) -> &'static [[u8; 4]; 256] {
    static mut LUT: [[u8; 4]; 256] = [[0; 4]; 256];
    static mut BUILT_FOR: i32 = -1;
    unsafe {
        if BUILT_FOR != comp as i32 {
            let cb = ledmapper_fx_vm::comp_bytes(comp);
            let mut i = 0usize;
            while i < 256 {
                let mut b = [0u8; 4];
                ledmapper_fx_vm::comp_store_num(comp, i as f32 / 255.0, &mut b[..cb]);
                LUT[i] = b;
                i += 1;
            }
            BUILT_FOR = comp as i32;
        }
        &*addr_of!(LUT)
    }
}

/// Dequantize texel `t` from the packed `prev` buffer to linear RGB in 0..1.
/// `palette` (0x00RRGGBB entries) is used only for INDEXED8. Grayscale formats
/// return `(g, g, g)`. Used by the general (non-f32-arena) store path; the f32
/// fast path in `handle_set_texture` bypasses this with byte-LUTs.
#[inline]
fn dequant_at(prev: &[u8], t: usize, format: u64, palette: &[u32]) -> (f32, f32, f32) {
    match format {
        TEX_RGB888 => {
            let o = t * 3;
            (prev[o] as f32 / 255.0, prev[o + 1] as f32 / 255.0, prev[o + 2] as f32 / 255.0)
        }
        TEX_RGB565 => {
            let o = t * 2;
            let v = (prev[o] as u16) | ((prev[o + 1] as u16) << 8); // little-endian
            (
                ((v >> 11) & 0x1f) as f32 / 31.0,
                ((v >> 5) & 0x3f) as f32 / 63.0,
                (v & 0x1f) as f32 / 31.0,
            )
        }
        TEX_RGB332 => {
            let v = prev[t];
            (((v >> 5) & 7) as f32 / 7.0, ((v >> 2) & 7) as f32 / 7.0, (v & 3) as f32 / 3.0)
        }
        TEX_INDEXED8 => {
            let v = palette.get(prev[t] as usize).copied().unwrap_or(0);
            (
                ((v >> 16) & 0xff) as f32 / 255.0,
                ((v >> 8) & 0xff) as f32 / 255.0,
                (v & 0xff) as f32 / 255.0,
            )
        }
        TEX_GRAY4 => {
            let byte = prev[t >> 1];
            let nib = if t & 1 == 0 { byte & 0x0f } else { byte >> 4 };
            let g = nib as f32 * (1.0 / 15.0);
            (g, g, g)
        }
        TEX_MONO => {
            let g = ((prev[t >> 3] >> (t & 7)) & 1) as f32;
            (g, g, g)
        }
        _ => {
            let g = prev[t] as f32 / 255.0; // GRAY8
            (g, g, g)
        }
    }
}

/// set_texture: stream a quantized frame into the active effect's 2D texture.
/// Walks SetTexture { tex_index=1, format=2, width=3, height=4, flags=5, data=6 }
/// (palette TODO). The payload is applied as an XOR delta into the kept previous
/// frame (a keyframe zeroes it first), optionally RLE'd (zero-run scheme), then
/// dequantized into the texture's arena slots. Silently drops on any mismatch.
/// `queue_all`: the lock-free ingest path (lm_tex_ingest) — never touch the arena,
/// queue every frame (due now when it has no present time) for the render task to
/// show at its next frame boundary. Err(()) when a frame can't be queued (indexed8,
/// or too big for a slot beside the delta buffer): the caller retries under the
/// player mutex with `queue_all` false (shown on arrival, as before).
unsafe fn handle_set_texture(
    frame: &[u8],
    now_ms: i64,
    queue_all: bool,
) -> Result<Option<pb::ServerMessage>, ()> {
    let Some(CArm::SetTexture(t)) = client_arm(frame) else {
        return Ok(None);
    };
    let (seq, present_at) = (t.seq(), t.present_at_ms());
    let ack = |queued: u32| (seq != 0).then(|| texture_ack(seq, queued));
    let (tex_index, format, width, height, flags) = (
        u64::from(t.tex_index()),
        u64::from(t.format()),
        u64::from(t.width()),
        u64::from(t.height()),
        u64::from(t.flags()),
    );
    let data = t.data();
    let mut palette = [0u32; TEX_PAL_MAX]; // INDEXED8 lookup (0x00RRGGBB)
    for (slot, v) in palette.iter_mut().zip(t.palette()) {
        *slot = v;
    }
    // Resolve the target texture in deck A's program (video drives deck A).
    let bytes = &(*addr_of!(DECK_A.bytes))[..DECK_A.len];
    let Ok(prog) = Program::parse(bytes) else {
        return Ok(ack(TEX_Q.len as u32));
    };
    let Some(d) = prog.buf_desc(tex_index as usize) else {
        return Ok(ack(TEX_Q.len as u32));
    };
    if d.kind != 1 || d.w as u64 != width || d.h as u64 != height {
        return Ok(ack(TEX_Q.len as u32)); // not a texture, or dimensions don't match
    }
    let n_texels = (width * height) as usize;
    let total = tex_packed_len(format, n_texels);
    if total == 0 || total > FX_TEX_PREV_MAX {
        return Ok(ack(TEX_Q.len as u32));
    }
    // The delta buffer shares the aux region with deck B: dropped while deck B
    // is loaded (the mutex is explicit — see FxAux).
    let Some(prev) = tex_prev() else {
        return Ok(ack(TEX_Q.len as u32));
    };
    let prev = &mut prev[..total];
    if flags & 0x01 == 0 {
        prev.fill(0); // keyframe: start from black, then XOR-apply the frame
    }
    // Apply the payload as an XOR delta into `prev` (a zero-run leaves it as-is).
    if flags & 0x02 != 0 {
        let mut j = 0usize;
        let mut p = 0usize;
        while j < total && p < data.len() {
            let Some(zeros) = rd_varint(data, &mut p) else {
                break;
            };
            j += zeros as usize;
            let Some(lits) = rd_varint(data, &mut p) else {
                break;
            };
            for _ in 0..lits {
                if j >= total || p >= data.len() {
                    break;
                }
                prev[j] ^= data[p];
                p += 1;
                j += 1;
            }
        }
    } else {
        for j in 0..data.len().min(total) {
            prev[j] ^= data[j];
        }
    }
    // Show now, or hold for the frame's present time (TEX_Q).
    let due = match (present_at, player().time_base_ms()) {
        (p, Some(epoch)) if p != 0 => Some(epoch + p as i64),
        _ => None,
    };
    let queueable = format != TEX_INDEXED8 && tex_q_cap(total) > 0;
    if queue_all && !queueable {
        return Err(());
    }
    let late = due.map_or(0, |d| now_ms - d);
    if late > TEX_LATE_DROP_MS && now_ms - TEX_STATS.shown_at_dev < TEX_STALE_SHOW_MS {
        // Too late to be in step with the other fixtures; decoded (the delta chain
        // holds) but not shown. Anything older still queued is stale too.
        TEX_STATS.dropped = TEX_STATS.dropped.wrapping_add(1 + TEX_Q.len as u32);
        TEX_Q.len = 0;
    } else if queueable && (queue_all || late < 0) {
        // Shown by the render task at a frame boundary (lm_tex_present): at its
        // present time, or at the next frame when it has none / is already due.
        tex_queue_push(prev, total, seq, due.unwrap_or(now_ms), tex_index, format, width, height);
    } else {
        TEX_STATS.dropped = TEX_STATS.dropped.wrapping_add(TEX_Q.len as u32);
        TEX_Q.len = 0;
        tex_store(tex_index, format, width, height, &prev[..total], &palette);
        tex_note_shown(seq, late, now_ms);
    }
    Ok(ack(TEX_Q.len as u32))
}

/// Lock-free video ingest (the netstack loop task, WITHOUT the player mutex): decode
/// a set_texture frame into the delta buffer and queue it for the render task,
/// which shows it at its next frame boundary (or at its present time). Waiting
/// for the player mutex, which render holds across update+shade, used to stall
/// the network loop 10+ ms per frame (and leave the RX ring undrained).
/// Returns the TextureAck length written to `out` (0 = no reply), -2 when the
/// frame is not a set_texture, or -3 when it can't be queued: the caller then
/// dispatches it the normal way under the player mutex.
///
/// # Safety
/// Loop task only, holding the texture-queue lock that `lm_tex_present`'s caller
/// also holds. Reads deck A's program, which only this task writes (set_effect /
/// submit_effect run on it, under the player mutex the render task honours).
#[no_mangle]
pub unsafe extern "C" fn lm_tex_ingest(
    data: *const u8,
    len: usize,
    now_ms: i64,
    out: *mut u8,
    out_cap: usize,
) -> i32 {
    if data.is_null() || out.is_null() || len == 0 {
        return -2;
    }
    let frame = core::slice::from_raw_parts(data, len);
    if !matches!(client_arm(frame), Some(CArm::SetTexture(_))) {
        return -2;
    }
    match handle_set_texture(frame, now_ms, true) {
        Err(()) => -3,
        Ok(r) => {
            LAST_TEXTURE_MS = Some(now_ms);
            match r {
                Some(reply) => encode_reply(&reply, out, out_cap),
                None => 0,
            }
        }
    }
}

/// Dequantize one packed frame (`prev`, the XOR-applied quantized texels) into
/// the texture's arena region of deck A's program.
unsafe fn tex_store(
    tex_index: u64,
    format: u64,
    width: u64,
    height: u64,
    prev: &[u8],
    palette: &[u32; TEX_PAL_MAX],
) {
    let palette = *palette;
    let bytes = &(*addr_of!(DECK_A.bytes))[..DECK_A.len];
    let Ok(prog) = Program::parse(bytes) else {
        return;
    };
    let Some(d) = prog.buf_desc(tex_index as usize) else {
        return;
    };
    if d.kind != 1 || d.w as u64 != width || d.h as u64 != height {
        return;
    }
    let n_texels = (width * height) as usize;
    if prev.len() < tex_packed_len(format, n_texels) {
        return;
    }
    // Dequantize prev -> the texture's arena region, PACKED at the texture's
    // declared component precision (FUG-10) so a narrow texture compresses the
    // stream on-device too. `comp_store_num` quantizes each float channel.
    let arena = &mut (*addr_of_mut!(FX_ARENA))[DECK_A.arena_off..DECK_A.arena_off + DECK_A.arena_len];
    let base = prog.buf_base(tex_index as usize, FX_F_LEDS as usize);
    let elem = d.elem as usize;
    let cb = ledmapper_fx_vm::comp_bytes(d.comp);
    let eb = d.elem_bytes();
    let comp = d.comp;
    // Hoist the arena bounds check out of the hot loop: every texel writes within
    // [base, base + n_texels*eb), so validate that span once, then write unchecked
    // per texel (this is the streaming decode's inner loop, run w*h times/frame).
    let end = base + n_texels * eb;
    if eb == 0 || end > arena.len() {
        return;
    }
    let gray = matches!(format, TEX_GRAY8 | TEX_GRAY4 | TEX_MONO);
    let chans = elem.min(4);

    // Fast path (any comp): precompute each channel level's packed `cb` bytes ONCE
    // and copy it per texel — no per-texel software-float on the FPU-less C6. The
    // LUTs are built with `comp_store_num`, so this is byte-identical to the
    // general path below for EVERY component precision, including a narrow
    // `: fixed8`/`: fixed16` arena (which decodes with zero per-texel float too).
    // Skips INDEXED8 (palette) and colour-into-scalar (needs a luma dot product).
    let lut_fast = (elem != 1 || gray)
        && matches!(
            format,
            TEX_GRAY8 | TEX_GRAY4 | TEX_MONO | TEX_RGB888 | TEX_RGB565 | TEX_RGB332
        );
    if lut_fast {
        let lut8 = tex_comp_lut8(comp); // 8-bit-channel levels -> packed `cb` bytes
        let mut alpha = [0u8; 4];
        ledmapper_fx_vm::comp_store_num(comp, 1.0, &mut alpha[..cb]);
        // Reduced-bit colour channels get their own small tables (built once per
        // frame via comp_store_num; only the active format's are populated).
        let mut l31 = [[0u8; 4]; 32];
        let mut l63 = [[0u8; 4]; 64];
        let mut l7 = [[0u8; 4]; 8];
        let mut l3 = [[0u8; 4]; 4];
        let build = |lut: &mut [[u8; 4]], denom: f32| {
            for (i, e) in lut.iter_mut().enumerate() {
                ledmapper_fx_vm::comp_store_num(comp, i as f32 / denom, &mut e[..cb]);
            }
        };
        match format {
            TEX_RGB565 => {
                build(&mut l31, 31.0);
                build(&mut l63, 63.0);
            }
            TEX_RGB332 => {
                build(&mut l7, 7.0);
                build(&mut l3, 3.0);
            }
            _ => {}
        }
        for t in 0..n_texels {
            let ab = base + t * eb;
            let (rb, gb, bb): (&[u8; 4], &[u8; 4], &[u8; 4]) = match format {
                TEX_GRAY4 => {
                    let byte = prev[t >> 1];
                    let nib = if t & 1 == 0 { byte & 0x0f } else { byte >> 4 };
                    let p = &lut8[nib as usize * 17]; // nib/15 == (nib*17)/255
                    (p, p, p)
                }
                TEX_MONO => {
                    let p = &lut8[((prev[t >> 3] >> (t & 7)) & 1) as usize * 255];
                    (p, p, p)
                }
                TEX_RGB888 => {
                    let o = t * 3;
                    (&lut8[prev[o] as usize], &lut8[prev[o + 1] as usize], &lut8[prev[o + 2] as usize])
                }
                TEX_RGB565 => {
                    let o = t * 2;
                    let v = (prev[o] as u16) | ((prev[o + 1] as u16) << 8);
                    (
                        &l31[((v >> 11) & 0x1f) as usize],
                        &l63[((v >> 5) & 0x3f) as usize],
                        &l31[(v & 0x1f) as usize],
                    )
                }
                TEX_RGB332 => {
                    let v = prev[t];
                    (&l7[((v >> 5) & 7) as usize], &l7[((v >> 2) & 7) as usize], &l3[(v & 3) as usize])
                }
                _ => {
                    let p = &lut8[prev[t] as usize]; // GRAY8
                    (p, p, p)
                }
            };
            for k in 0..chans {
                let o = ab + k * cb;
                let src: &[u8; 4] = match k {
                    0 => rb,
                    1 => gb,
                    2 => bb,
                    _ => &alpha,
                };
                arena.get_unchecked_mut(o..o + cb).copy_from_slice(&src[..cb]);
            }
        }
        return;
    }

    // General path: any component precision. `comp_store_num` quantizes each float
    // channel to the arena's storage precision.
    // A vec4 texture's 4th channel is a constant 1.0 — quantize it once.
    let mut alpha = [0u8; 4];
    ledmapper_fx_vm::comp_store_num(comp, 1.0, &mut alpha[..cb]);
    for t in 0..n_texels {
        let (r, g, b) = dequant_at(prev, t, format, &palette);
        let ab = base + t * eb;
        if elem == 1 {
            // Scalar texture stores the luma; a grayscale source already carries
            // it (r==g==b==g), so skip the Rec.601 dot product there.
            let luma = if gray { g } else { 0.299 * r + 0.587 * g + 0.114 * b };
            ledmapper_fx_vm::comp_store_num(comp, luma, arena.get_unchecked_mut(ab..ab + cb));
        } else if gray {
            // Grayscale: all colour channels are equal, so quantize once and
            // replicate the packed bytes; the alpha channel is the const stamp.
            let mut stamp = [0u8; 4];
            ledmapper_fx_vm::comp_store_num(comp, g, &mut stamp[..cb]);
            for k in 0..chans {
                let o = ab + k * cb;
                let src = if k < 3 { &stamp[..cb] } else { &alpha[..cb] };
                arena.get_unchecked_mut(o..o + cb).copy_from_slice(src);
            }
        } else {
            let ch = [r, g, b, 1.0];
            // `k` drives both the channel value (`ch[k]`) and the byte offset
            // (`ab + k * cb`) into the arena, so an iterator would obscure it.
            #[allow(clippy::needless_range_loop)]
            for k in 0..chans {
                let o = ab + k * cb;
                ledmapper_fx_vm::comp_store_num(comp, ch[k], arena.get_unchecked_mut(o..o + cb));
            }
        }
    }
}

/// The deck the last effect arm targeted (0 = A). main.cpp persists only deck
/// A's frames (deck B is runtime-only), so it reads this after the handle.
static mut FX_LAST_DECK: u32 = 0;

/// The deck the effect arm just handled targeted (0 = A, 1 = B).
///
/// # Safety
/// Single firmware thread, after `lm_player_handle`.
#[no_mangle]
pub unsafe extern "C" fn lm_fx_last_deck() -> u32 {
    FX_LAST_DECK
}

/// Show mode's black on an empty deck (web/src/ui/screens/showEmptyDeck.ts BLACK_ID).
const SHOW_BLACK_ID: &str = "__show_black";

/// Deck A was last cleared of Show mode's black.
static mut A_BLACK_OFF: bool = false;

/// Deck A holds Show mode's black, or it was just taken off again: nothing about it is saved, or a lamp that lost power
/// in a show would start dark instead of with the effect it had.
///
/// # Safety
/// As [`lm_fx_last_deck`].
#[no_mangle]
pub unsafe extern "C" fn lm_fx_a_is_black() -> bool {
    match (*addr_of!(DECK_A)).effect_id() {
        "" => A_BLACK_OFF,
        id => id == SHOW_BLACK_ID,
    }
}

/// A wire `deck` field → a deck index (anything but 1 is deck A, so an older
/// client that never sets it keeps today's single-deck behaviour).
fn deck_index(deck: u32) -> usize {
    if deck == 1 {
        DECK_B_IDX
    } else {
        DECK_A_IDX
    }
}

/// set_effect: "" / "off" clears the deck — deck A back to idle; deck B parks
/// (stays loaded, inactive) so a show can bring it back without a re-upload
/// (a second "off" on a parked deck B frees it). Any other id activates whatever
/// the deck holds (one effect per deck). Reply: playback_state (via the session
/// core, so the app's playback UI stays consistent).
unsafe fn handle_set_effect(frame: &[u8]) -> pb::ServerMessage {
    let (id, d) = match client_arm(frame) {
        Some(CArm::SetEffect(m)) => (m.effect_id(), deck_index(m.deck())),
        _ => ("", DECK_A_IDX),
    };
    FX_LAST_DECK = d as u32;
    apply_set_effect(id, d);
    // Ack with the session's playback state so the app's playback UI stays put.
    player().playback_reply()
}

/// set_effect's device side (also the scheduled path, at a frame boundary).
unsafe fn apply_set_effect(id: &str, d: usize) {
    if id.is_empty() || id == "off" {
        if d == DECK_B_IDX && deck_renders(DECK_B_IDX) {
            fx_set_active(DECK_B_IDX, false);
        } else {
            if d == DECK_A_IDX {
                A_BLACK_OFF = (*addr_of!(DECK_A)).effect_id() == SHOW_BLACK_ID;
            }
            fx_clear(d);
        }
    } else {
        fx_set_active(d, true);
    }
}

/// Whether the last set_uniforms asked to be persisted (SetUniforms.commit; unset =
/// true, the old always-persist behaviour). main.cpp reads it to skip the
/// coalesced save of an uncommitted (live-only) update.
static mut UNIFORMS_COMMIT: bool = true;

/// Whether the set_uniforms just handled should be persisted (see `UNIFORMS_COMMIT`).
///
/// # Safety
/// Single firmware thread, after `lm_player_handle`.
#[no_mangle]
pub unsafe extern "C" fn lm_set_uniforms_commit() -> bool {
    UNIFORMS_COMMIT
}

/// set_uniforms: apply every UniformValue{slot, value[]} to the deck's VM (a
/// running keypoint morph on that deck stops where it is — the slider wins).
/// Reply: playback_state.
unsafe fn handle_set_uniforms(frame: &[u8]) -> pb::ServerMessage {
    // Live moves still waiting for the next frame are OLDER than this set: apply them
    // first so this one wins (loop task, under the player lock: no drain can race).
    live_apply();
    note_set_uniforms(frame);
    apply_set_uniforms(frame);
    player().playback_reply()
}

/// What main.cpp's persist step reads after a set_uniforms (the deck, and whether to
/// save it) — on arrival, also for a scheduled one.
unsafe fn note_set_uniforms(frame: &[u8]) {
    UNIFORMS_COMMIT = true;
    FX_LAST_DECK = 0;
    if let Some(CArm::SetUniforms(m)) = client_arm(frame) {
        let d = deck_index(m.deck());
        FX_LAST_DECK = d as u32;
        // SetUniforms.commit: unset = persist (the old always-persist behaviour).
        // Deck B is never persisted.
        UNIFORMS_COMMIT = m.commit().unwrap_or(true) && d == DECK_A_IDX;
    }
}

/// set_uniforms' device side (also the scheduled path, at a frame boundary): every
/// value onto the deck's VM; a running keypoint morph on that deck stops.
unsafe fn apply_set_uniforms(frame: &[u8]) {
    if let Some(CArm::SetUniforms(m)) = client_arm(frame) {
        let d = deck_index(m.deck());
        // For one effect only ("fx_values_for"): never onto another (a late member's
        // outgoing effect, before the incoming one loaded).
        let only = m.effect_id();
        if !only.is_empty() {
            let running = deck(d).and_then(|p| (*p).id.get(..(*p).id_len));
            let ok = running == Some(only.as_bytes());
            note_values_for(ok, d, only.as_bytes(), running.unwrap_or(&[]), m.values().count());
            if !ok {
                return;
            }
        }
        if let Some(p) = deck(d) {
            (*p).morph.cancel();
        }
        for uv in m.values() {
            // UniformValue { slot, repeated float value } — packed or not; up
            // to a whole mat4 (16 floats) into consecutive slots from `slot`.
            let mut vals = [0.0f32; osc::MAX_WIDTH];
            let mut n = 0;
            for (dst, v) in vals.iter_mut().zip(uv.value()) {
                *dst = v;
                n += 1;
            }
            if n > 0 {
                fx_set_uniform(d, uv.slot(), &vals[..n]);
            }
        }
    }
}

/// The last start-values outcome (set_uniforms{effect_id}, "fx_values_for"), noted on the
/// render task and logged by the loop task ([`lm_fx_values_line`]).
struct ValuesNote {
    /// 0 none waiting, 1 applied, 2 dropped (the deck runs another effect).
    what: u8,
    deck: u8,
    n: u8,
    /// A staged load was still pending when they were dropped (they came before it).
    staged_pending: bool,
    want: [u8; 24],
    want_len: u8,
    running: [u8; 24],
    running_len: u8,
}

static mut VALUES_NOTE: ValuesNote =
    ValuesNote { what: 0, deck: 0, n: 0, staged_pending: false, want: [0; 24], want_len: 0, running: [0; 24], running_len: 0 };

unsafe fn note_values_for(ok: bool, deck: usize, want: &[u8], running: &[u8], n: usize) {
    let v = &mut *addr_of_mut!(VALUES_NOTE);
    v.what = if ok { 1 } else { 2 };
    v.deck = deck as u8;
    v.n = n.min(255) as u8;
    v.staged_pending = (*addr_of!(STAGED)).is_some_and(|s| !s.direct);
    let w = want.len().min(v.want.len());
    v.want[..w].copy_from_slice(&want[..w]);
    v.want_len = w as u8;
    let r = running.len().min(v.running.len());
    v.running[..r].copy_from_slice(&running[..r]);
    v.running_len = r as u8;
}

/// The last start-values outcome as one `[fx]` line (NUL-terminated) into `out`, once;
/// 0 when there is none. `[fx] start values for "cue1" applied deck=0 n=1`, or
/// `[fx] start values for "cue1" dropped: deck 0 runs "storm7" (staged load pending)`.
///
/// # Safety
/// `out` writable for `cap` bytes. Loop task, under the player mutex.
#[no_mangle]
pub unsafe extern "C" fn lm_fx_values_line(out: *mut u8, cap: usize) -> usize {
    use core::fmt::Write;
    let v = &mut *addr_of_mut!(VALUES_NOTE);
    if v.what == 0 || out.is_null() || cap == 0 {
        return 0;
    }
    let mut l = crate::clock_ffi::Line { buf: core::slice::from_raw_parts_mut(out, cap), n: 0 };
    let want = core::str::from_utf8(&v.want[..v.want_len as usize]).unwrap_or("?");
    let running = core::str::from_utf8(&v.running[..v.running_len as usize]).unwrap_or("?");
    let _ = if v.what == 1 {
        write!(l, "[fx] start values for \"{want}\" applied deck={} n={}", v.deck, v.n)
    } else {
        write!(
            l,
            "[fx] start values for \"{want}\" dropped: deck {} runs \"{running}\"{}",
            v.deck,
            if v.staged_pending { " (staged load pending)" } else { "" }
        )
    };
    v.what = 0;
    let n = l.n;
    l.buf[n] = 0;
    n
}

/// A protobuf writer over the reply buffer that can also just count (for the
/// length prefix of a message written in place). `n` is bytes written/counted;
/// `ok` turns false when a real write would overflow.
struct PbOut<'a> {
    buf: Option<&'a mut [u8]>,
    n: usize,
    ok: bool,
}

impl PbOut<'_> {
    fn byte(&mut self, b: u8) {
        if let Some(buf) = self.buf.as_deref_mut() {
            match buf.get_mut(self.n) {
                Some(slot) => *slot = b,
                None => self.ok = false,
            }
        }
        self.n += 1;
    }
    fn varint(&mut self, mut v: u64) {
        loop {
            let b = (v & 0x7f) as u8;
            v >>= 7;
            if v == 0 {
                self.byte(b);
                return;
            }
            self.byte(b | 0x80);
        }
    }
    fn key(&mut self, field: u32, wire: u8) {
        self.varint(((field as u64) << 3) | wire as u64);
    }
    /// A 32-bit fixed field (wire type 5): a `float` as its bits, or fixed32.
    fn fixed32(&mut self, field: u32, v: u32) {
        self.key(field, 5);
        for b in v.to_le_bytes() {
            self.byte(b);
        }
    }
    fn uint(&mut self, field: u32, v: u64) {
        self.key(field, 0);
        self.varint(v);
    }
    fn bytes(&mut self, field: u32, b: &[u8]) {
        self.key(field, 2);
        self.varint(b.len() as u64);
        for &x in b {
            self.byte(x);
        }
    }
    /// A `{ uint32 slot_or_name = 1; repeated float value = 2 [packed]; }`
    /// submessage (UniformValue / KeypointValue) at `field`; `key1` is the
    /// slot (varint) or the name (bytes).
    fn value_msg(&mut self, field: u32, key1: ValueKey, vals: &[f32]) {
        let k1 = match key1 {
            ValueKey::Slot(s) => 1 + varint_len(s as u64),
            ValueKey::Name(n) => 1 + varint_len(n.len() as u64) + n.len(),
        };
        let inner = k1 + 1 + varint_len((vals.len() * 4) as u64) + vals.len() * 4;
        self.key(field, 2);
        self.varint(inner as u64);
        match key1 {
            ValueKey::Slot(s) => self.uint(1, s as u64),
            ValueKey::Name(n) => self.bytes(1, n),
        }
        self.key(2, 2);
        self.varint((vals.len() * 4) as u64);
        for v in vals {
            for b in v.to_le_bytes() {
                self.byte(b);
            }
        }
    }
}

impl PbOut<'_> {
    /// Slot-keyed values (UniformValue) of one uniform, as consecutive chunks of
    /// at most 4 floats at `slot`, `slot + 4`, ... — every UniformValue on the
    /// wire stays a scalar..vec4, so readers built for 4-float values (and the
    /// host protocol types' 4-float cap) keep decoding a mat3/mat4 uniform.
    fn value_msgs(&mut self, field: u32, slot: u32, vals: &[f32]) {
        for (k, part) in vals.chunks(4).enumerate() {
            self.value_msg(field, ValueKey::Slot(slot + 4 * k as u32), part);
        }
    }
}

#[derive(Clone, Copy)]
enum ValueKey<'a> {
    Slot(u32),
    Name(&'a [u8]),
}

/// Write `ServerMessage.<field>` (a LEN arm) around the body `body` writes, in
/// ONE pass: the body goes in after a reserved 4-byte key+length header, which
/// is then filled and the body slid down to meet it. Bodies are < 16 KiB.
unsafe fn write_arm(out: *mut u8, out_cap: usize, field: u32, body: impl FnOnce(&mut PbOut)) -> i32 {
    const HDR: usize = 4;
    if out_cap <= HDR {
        return -2;
    }
    let buf = core::slice::from_raw_parts_mut(out, out_cap);
    let n = {
        let mut w = PbOut { buf: Some(&mut buf[HDR..]), n: 0, ok: true };
        body(&mut w);
        if !w.ok || w.n >= 1 << 14 {
            return -2;
        }
        w.n
    };
    let mut h = PbOut { buf: Some(&mut buf[..HDR]), n: 0, ok: true };
    h.key(field, 2);
    h.varint(n as u64);
    let hn = h.n;
    buf.copy_within(HDR..HDR + n, hn);
    (hn + n) as i32
}

/// The pieces of the uniform manifest `m` (the compiler's JSON) with each uniform's
/// description (its last key, `"doc":"..."`) left out. The key can't start inside a string:
/// the compiler escapes the quotes there.
fn without_docs(m: &[u8], mut put: impl FnMut(&[u8])) {
    const KEY: &[u8] = b",\"doc\":\"";
    let mut rest = m;
    while let Some(k) = rest.windows(KEY.len()).position(|w| w == KEY) {
        put(&rest[..k]);
        let mut i = k + KEY.len();
        while rest.get(i).is_some_and(|&c| c != b'"') {
            i += if rest[i] == b'\\' { 2 } else { 1 };
        }
        rest = rest.get(i + 1..).unwrap_or(&[]);
    }
    put(rest);
}

/// The EffectUniforms fields (effect_id, manifest, current, textures, deck) of
/// deck `d`'s loaded effect, into `w`; `docs`: with the uniforms' descriptions.
unsafe fn write_effect_uniforms(w: &mut PbOut, d: usize, p: *mut DeckState, prog: &Program, docs: bool) {
    let id = &(*p).id[..(*p).id_len];
    if !id.is_empty() {
        w.bytes(1, id);
    }
    if docs {
        w.bytes(2, prog.manifest);
    } else {
        let mut n = 0;
        without_docs(prog.manifest, |b| n += b.len());
        w.key(2, 2);
        w.varint(n as u64);
        without_docs(prog.manifest, |b| b.iter().for_each(|&x| w.byte(x)));
    }
    // current = 3: each manifest uniform's live value, read back from the VM.
    write_current(w, 3, d, p);
    // textures = 4: the declared 2D textures (buffer kind=1), so a texture source
    // learns the exact dimensions set_texture requires (a mismatch is dropped).
    for i in 0..prog.n_buffers as usize {
        let Some(bd) = prog.buf_desc(i) else { continue };
        if bd.kind != 1 {
            continue;
        }
        let fields = [(1, i as u64), (2, bd.w as u64), (3, bd.h as u64), (4, bd.elem as u64)];
        let inner: usize = fields.iter().map(|&(_, v)| 1 + varint_len(v)).sum();
        w.key(4, 2);
        w.varint(inner as u64);
        for (f, v) in fields {
            w.uint(f, v);
        }
    }
    if d != DECK_A_IDX {
        w.uint(5, d as u64);
    }
}

/// Deck `d`'s live uniform values as UniformValue messages at `field`. The deck OSC
/// drives walks its table (every uniform it can drive); the other deck its blend rules
/// (the same uniforms, within the keypoint bounds).
#[inline(never)]
unsafe fn write_current(w: &mut PbOut, field: u32, d: usize, p: *mut DeckState) {
    let Some(vm) = (*p).vm.as_ref() else { return };
    let mut put = |slot: usize, width: usize| {
        if let Some(vals) = vm.uniforms.get(slot..slot + width) {
            w.value_msgs(field, slot as u32, vals);
        }
    };
    if d == OSC_TABLE_DECK && !OSC_TABLE_STALE {
        for port in (*addr_of!(OSC_TABLE)).ports() {
            put(port.slot as usize, port.width as usize);
        }
    } else {
        for r in (*p).morph.rules.rules() {
            put(r.slot as usize, r.width as usize);
        }
    }
}

/// The deck a get_effect_uniforms asks about and its program; None when nothing renders there.
unsafe fn effect_uniforms_of(frame: &[u8]) -> Option<(usize, *mut DeckState, Program<'static>)> {
    let d = match client_arm(frame) {
        Some(CArm::GetEffectUniforms(m)) => deck_index(m.deck()),
        _ => DECK_A_IDX,
    };
    let p = deck(d)?;
    if !(*p).renders() {
        return None;
    }
    let bytes: &'static [u8] = &(&(*p).bytes)[..(*p).len];
    Some((d, p, Program::parse(bytes).ok()?))
}

/// get_effect_uniforms: the deck's EffectUniforms (its id, the uniform manifest
/// from its .fxb, each uniform's current value, its texture ports), encoded
/// straight into `out` — the manifest is effect-sized, well past the firmware
/// profile's inline bytes cap. Too large for `out`: without the uniforms' descriptions,
/// which no control needs. Error `no_effect` when the deck has nothing active.
unsafe fn handle_get_effect_uniforms(frame: &[u8], out: *mut u8, out_cap: usize) -> i32 {
    let Some((d, p, prog)) = effect_uniforms_of(frame) else {
        return encode_reply(&fx_error("no_effect", "no active effect to describe"), out, out_cap);
    };
    let reply = |docs: bool| write_arm(out, out_cap, 16, |w| write_effect_uniforms(w, d, p, &prog, docs));
    match reply(true) {
        -2 => reply(false),
        n => n,
    }
}

/// The buffer [`lm_player_handle`] needs to answer the get_effect_uniforms `frame` without
/// the descriptions (what it falls back to), for one that outgrew the transport's reply
/// buffer. 0: nothing to describe.
///
/// # Safety
/// `data` must point to `len` readable bytes. Under the player lock.
#[no_mangle]
pub unsafe extern "C" fn lm_effect_uniforms_need(data: *const u8, len: usize) -> usize {
    if data.is_null() {
        return 0;
    }
    let Some((d, p, prog)) = effect_uniforms_of(core::slice::from_raw_parts(data, len)) else { return 0 };
    let mut w = PbOut { buf: None, n: 0, ok: true };
    write_effect_uniforms(&mut w, d, p, &prog, false);
    w.n + 4 // write_arm's header
}

/// Encode the `error{too_large}` reply to a request whose answer outgrew the reply buffer
/// (-2 from [`lm_player_handle`] and the other handlers): the request fails, the connection
/// stays. Returns the encoded length.
///
/// # Safety
/// `out` must point to `out_cap` writable bytes.
#[no_mangle]
pub unsafe extern "C" fn lm_encode_reply_too_large(out: *mut u8, out_cap: usize) -> i32 {
    if out.is_null() {
        return -1;
    }
    encode_reply(&fx_error("too_large", "the answer exceeds this player's reply buffer"), out, out_cap)
}

/// set_fps: pin the effect framerate to `target_fps` (snapped to the 5-fps
/// ladder; 0 = autoscale). The deprecated `no_abort` is ignored: the player
/// never parks a slow effect, so there is nothing to hold off. Reply:
/// fps_state, so the app's control reflects what the player actually adopted.
unsafe fn handle_set_fps(frame: &[u8]) -> pb::ServerMessage {
    let target = match client_arm(frame) {
        Some(CArm::SetFps(m)) => m.target_fps(),
        _ => 0,
    };
    let c = &mut *addr_of_mut!(FPS);
    // set_target snaps onto the ladder (held to the strip's floor and wire
    // ceiling); cap first so a wild value can't overflow the snap arithmetic.
    // (A mode change that clears the lag is pushed by the next lag-notify check.)
    c.set_target(target.min(MAX_FPS));
    build_fps_state()
}

/// An FpsState from the live autoscaler. `aborted` / `no_abort` are deprecated
/// and always false: a slow effect lags (`lagging`, `current_fps` = what it
/// achieves), it is never parked.
unsafe fn build_fps_state() -> pb::ServerMessage {
    let c = &*addr_of!(FPS);
    let mut s = pb::FpsState::default();
    s.r#target_fps = c.pinned_fps();
    s.r#current_fps = c.current_fps();
    // The autoscaler's lowest rung for this strip (25 fps up to 512 LEDs, lower
    // past it); an effect slower than it runs as fast as it can.
    s.r#min_fps = c.min_fps();
    // The ladder's top as the strip's wire allows it (MAX_FPS when unbounded).
    s.r#max_fps = c.max_fps();
    s.r#auto = !c.is_pinned();
    s.r#lagging = c.lagging();
    s.r#achieved_fps = c.achieved_fps();
    pb::ServerMessage { r#msg: Some(pb::ServerMessage_::Msg::FpsState(s)) }
}

/// get_tls_info: the per-device TLS identity as the firmware last published it.
unsafe fn handle_get_tls_info() -> pb::ServerMessage {
    let mut t = pb::TlsInfo::default();
    let _ = t.r#state.push_str(tls_state());
    let _ = t.r#cert_sha256.push_str(tls_sha());
    t.r#persisted = (*addr_of!(TLS_ID)).persisted;
    pb::ServerMessage { r#msg: Some(pb::ServerMessage_::Msg::TlsInfo(t)) }
}

/// get_storage: littlefs usage as main.cpp last published it (lm_set_fs_usage).
fn handle_get_storage() -> pb::ServerMessage {
    let s = pb::StorageInfo {
        r#used_bytes: FS_USAGE[0].load(core::sync::atomic::Ordering::Relaxed),
        r#total_bytes: FS_USAGE[1].load(core::sync::atomic::Ordering::Relaxed),
        r#reserve_bytes: FS_USAGE[2].load(core::sync::atomic::Ordering::Relaxed),
        r#unavailable: STORAGE_LOST.load(core::sync::atomic::Ordering::Relaxed),
        r#link_only: false,
    };
    pb::ServerMessage { r#msg: Some(pb::ServerMessage_::Msg::StorageInfo(s)) }
}

/// reset_storage: only a storage that couldn't be read is ever cleared, so a stray or
/// repeated request can't cost a working lamp its map.
fn handle_reset_storage() -> pb::ServerMessage {
    if !STORAGE_LOST.load(core::sync::atomic::Ordering::Relaxed) {
        return fx_error("storage_ok", "the lamp's storage works; it is not reset");
    }
    STORAGE_RESET.store(true, core::sync::atomic::Ordering::Relaxed);
    handle_get_storage()
}

/// list_effects: one entry per loaded deck (deck A's is the persisted one: boot
/// replays it), as an EffectList.
unsafe fn handle_list_effects() -> pb::ServerMessage {
    let mut list = pb::EffectList::default();
    for d in 0..N_DECKS {
        let Some(p) = deck(d) else { continue };
        if !(*p).loaded() {
            continue;
        }
        let mut e = pb::StoredEffect::default();
        let _ = e.r#effect_id.push_str((*p).effect_id());
        e.r#fxb_bytes = (*p).len as u32;
        e.r#active = (*p).active;
        e.r#deck = d as u32;
        // LED groups: the core's import table, the bound module and the link state.
        let l = (*p).link;
        e.r#import_hash = l.import_hash;
        e.r#module_hash = l.module_hash;
        e.r#link = pb::FxLinkState(l.state() as i32);
        let _ = list.r#effects.push(e);
    }
    pb::ServerMessage { r#msg: Some(pb::ServerMessage_::Msg::EffectList(list)) }
}

// -- uniform keypoints (docs/design/uniform-keypoints.md) ---------------------
// Rust owns the format and the blend (ledmapper_keypoint); C++ owns the
// filesystem and hands three hooks in at boot (lm_kp_set_store). One small
// littlefs file per keypoint: "kp_<fnv32(effect_id)>.<index>" under the FS base,
// written power-loss-safe by the C++ side (temp + fsync + rename).

type KpRead = unsafe extern "C" fn(name: *const u8, name_len: usize, buf: *mut u8, cap: usize) -> i32;
/// Returns [`effect_store::WRITE_OK`], [`effect_store::WRITE_NO_SPACE`] (a new look would take the
/// room kept for the lamp's own files) or anything else for a failed write.
type KpWrite = unsafe extern "C" fn(name: *const u8, name_len: usize, buf: *const u8, len: usize) -> i32;
type KpRemove = unsafe extern "C" fn(name: *const u8, name_len: usize);

static mut KP_READ: Option<KpRead> = None;
static mut KP_WRITE: Option<KpWrite> = None;
static mut KP_REMOVE: Option<KpRemove> = None;
/// The one record buffer (save encodes into it, every read lands in it).
static mut KP_IO: [u8; kp::RECORD_CAP] = [0; kp::RECORD_CAP];
/// Whether the blend just handled asked to persist its target (deck A only).
static mut KP_COMMIT: bool = false;
/// Deck A's last blend target, for lm_kp_commit_frame.
static mut KP_COMMIT_DECK: usize = DECK_A_IDX;

/// Install the keypoint store hooks (C++: littlefs). Without them every
/// keypoint arm answers `no_store`.
///
/// # Safety
/// The hooks must be valid for the process lifetime; single firmware thread.
#[no_mangle]
pub unsafe extern "C" fn lm_kp_set_store(read: Option<KpRead>, write: Option<KpWrite>, remove: Option<KpRemove>) {
    KP_READ = read;
    KP_WRITE = write;
    KP_REMOVE = remove;
}

/// "kp_xxxxxxxx.n" for effect key `key`, index `n`.
fn kp_file(key: u32, n: usize) -> ([u8; 16], usize) {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut b = [0u8; 16];
    b[..3].copy_from_slice(b"kp_");
    for i in 0..8 {
        b[3 + i] = HEX[((key >> (28 - 4 * i)) & 0xf) as usize];
    }
    b[11] = b'.';
    let mut len = 12;
    if n >= 10 {
        b[len] = b'0' + (n / 10) as u8;
        len += 1;
    }
    b[len] = b'0' + (n % 10) as u8;
    (b, len + 1)
}

/// The keypoint file key the keypoint arm in `frame` addresses (0: not a keypoint arm, or
/// nothing to address). main.cpp reads that effect's `kp_<key>.<n>` files BEFORE it takes the
/// player mutex, so the handler reads nothing from flash while the render task waits on the
/// lock (PR-41). Needs the mutex (the deck's effect), not the flash.
///
/// # Safety
/// `frame` valid for `len` bytes; player mutex held.
#[no_mangle]
pub unsafe extern "C" fn lm_kp_key(frame: *const u8, len: usize) -> u32 {
    let f = core::slice::from_raw_parts(frame, len);
    let (d, id) = match client_arm(f) {
        Some(CArm::SaveKeypoint(m)) => (deck_index(m.deck()), None),
        Some(CArm::BlendKeypoints(m)) => (deck_index(m.deck()), None),
        Some(CArm::DeleteKeypoint(m)) => (deck_index(m.deck()), m.effect_id()),
        Some(CArm::ListKeypoints(m)) => (deck_index(m.deck()), m.effect_id()),
        Some(CArm::GetKeypoint(m)) => (deck_index(m.deck()), m.effect_id()),
        _ => return 0,
    };
    kp_target(d, id).map_or(0, |(k, _)| k)
}

/// Which of the effects `keys` (kp_file's) this lamp holds: loaded on a deck, or in the effect
/// store. A bit per key. main.cpp asks before it lists or removes looks (look_cleanup.h).
///
/// # Safety
/// `keys` valid for `n` values (at most 32); player mutex held.
#[no_mangle]
pub unsafe extern "C" fn lm_looks_in_use(keys: *const u32, n: usize) -> u32 {
    let keys = core::slice::from_raw_parts(keys, n.min(32));
    let mut used = 0;
    let mut mark = |id: &[u8]| {
        let k = kp::fnv1a(id);
        used |= keys.iter().enumerate().filter(|(_, &x)| x == k).fold(0, |m, (i, _)| m | 1 << i);
    };
    for d in 0..N_DECKS {
        if let Some(p) = deck(d).filter(|p| (**p).loaded()) {
            mark((*p).effect_id().as_bytes());
        }
    }
    effect_store::for_each_id(mark);
    used
}

/// The error a look message (look_cleanup.h) answers with, encoded into `out`.
///
/// # Safety
/// `code` NUL-terminated, `out` valid for `cap` bytes.
#[no_mangle]
pub unsafe extern "C" fn lm_looks_error(code: *const core::ffi::c_char, out: *mut u8, cap: usize) -> i32 {
    let code = core::ffi::CStr::from_ptr(code).to_str().unwrap_or("no_store");
    reply_msg(&fx_error(code, "saved looks: the request or the storage can't be read"), out, cap)
}

/// Read record `n` of effect `key` into KP_IO; its length, if it exists.
unsafe fn kp_read(key: u32, n: usize) -> Option<usize> {
    let read = KP_READ?;
    let (f, fl) = kp_file(key, n);
    let io = &mut *addr_of_mut!(KP_IO);
    let got = read(f.as_ptr(), fl, io.as_mut_ptr(), io.len());
    (got > 0).then_some(got as usize)
}

/// The stored index of keypoint `name` for effect `key`.
unsafe fn kp_find(key: u32, name: &[u8]) -> Option<usize> {
    (0..kp::MAX_KEYPOINTS).find(|&n| {
        kp_read(key, n).is_some_and(|len| kp::record_info(&(*addr_of!(KP_IO))[..len]).is_ok_and(|i| i.name == name))
    })
}

/// Which effect a keypoint arm addresses: `effect_id` if given, else the one
/// loaded on the deck. (key, the deck when it holds that effect).
unsafe fn kp_target(d: usize, effect_id: Option<&str>) -> Result<(u32, Option<*mut DeckState>), pb::ServerMessage> {
    if (*addr_of!(KP_READ)).is_none() || (*addr_of!(KP_WRITE)).is_none() {
        return Err(fx_error("no_store", "keypoint storage is unavailable"));
    }
    let loaded = deck(d).filter(|p| (**p).loaded());
    let id = match (effect_id, loaded) {
        (Some(id), _) if !id.is_empty() => id,
        (_, Some(p)) => (*p).effect_id(),
        _ => return Err(fx_error("no_effect", "no effect loaded on that deck")),
    };
    if id.is_empty() {
        return Err(fx_error("no_effect", "the deck's effect has no effect_id"));
    }
    let on_deck = loaded.filter(|p| (**p).effect_id() == id);
    Ok((kp::fnv1a(id.as_bytes()), on_deck))
}

/// The KeypointList reply for effect `key` (stale = saved against another build
/// of the effect on the deck).
unsafe fn kp_list_reply(d: usize, key: u32, effect_id: &str, on_deck: Option<*mut DeckState>, out: *mut u8, cap: usize) -> i32 {
    let hash = on_deck.map(|p| (*p).morph.rules.manifest_hash);
    write_arm(out, cap, 22, |w| {
        w.bytes(1, effect_id.as_bytes());
        if d != DECK_A_IDX {
            w.uint(2, d as u64);
        }
        for n in 0..kp::MAX_KEYPOINTS {
            let Some(len) = kp_read(key, n) else { continue };
            let Ok(info) = kp::record_info(&(*addr_of!(KP_IO))[..len]) else { continue };
            let stale = hash.is_some_and(|h| h != info.manifest_hash);
            let inner = 1 + varint_len(n as u64) + 1 + varint_len(info.name.len() as u64) + info.name.len() + if stale { 2 } else { 0 };
            w.key(3, 2);
            w.varint(inner as u64);
            w.uint(1, n as u64);
            w.bytes(2, info.name);
            if stale {
                w.uint(3, 1);
            }
        }
        w.uint(4, kp::MAX_KEYPOINTS as u64);
    })
}

/// The effect id a keypoint arm resolved to (for the reply).
unsafe fn kp_effect_id<'a>(given: Option<&'a str>, on_deck: Option<*mut DeckState>, d: usize) -> &'a str {
    match given {
        Some(id) if !id.is_empty() => id,
        _ => on_deck.or_else(|| deck(d)).map(|p| (*p).effect_id()).unwrap_or(""),
    }
}

/// Reply with `msg` encoded into `out`.
fn reply_msg(msg: &pb::ServerMessage, out: *mut u8, cap: usize) -> i32 {
    encode_reply(msg, out, cap)
}

unsafe fn handle_list_keypoints(frame: &[u8], out: *mut u8, cap: usize) -> i32 {
    let Some(CArm::ListKeypoints(m)) = client_arm(frame) else {
        return reply_msg(&fx_error("bad_keypoint", "list_keypoints is malformed"), out, cap);
    };
    let d = deck_index(m.deck());
    match kp_target(d, m.effect_id()) {
        Ok((key, on_deck)) => {
            let id = kp_effect_id(m.effect_id(), on_deck, d);
            kp_list_reply(d, key, id, on_deck, out, cap)
        }
        Err(e) => reply_msg(&e, out, cap),
    }
}

unsafe fn handle_save_keypoint(frame: &[u8], out: *mut u8, cap: usize) -> i32 {
    let Some(CArm::SaveKeypoint(m)) = client_arm(frame) else {
        return reply_msg(&fx_error("bad_keypoint", "save_keypoint is malformed"), out, cap);
    };
    let d = deck_index(m.deck());
    let (key, on_deck) = match kp_target(d, None) {
        Ok(t) => t,
        Err(e) => return reply_msg(&e, out, cap),
    };
    let Some(p) = on_deck else {
        return reply_msg(&fx_error("no_effect", "no effect loaded on that deck"), out, cap);
    };
    let name = m.name().as_bytes();
    if name.is_empty() || name.len() > kp::MAX_NAME {
        return reply_msg(&fx_error("bad_keypoint", "keypoint names are 1..32 bytes"), out, cap);
    }
    let rules = &(*p).morph.rules;
    if rules.is_empty() {
        return reply_msg(&fx_error("bad_keypoint", "the effect declares no uniforms"), out, cap);
    }
    // The values: the deck's live uniforms, or the given slot-addressed ones.
    let mut vals = kp::UNSET;
    let mut explicit = false;
    for uv in m.values() {
        explicit = true;
        let Some(r) = rules.by_slot(uv.slot()) else { continue };
        let mut c = (uv.slot() - r.slot as u32) as usize;
        for v in uv.value() {
            if c >= r.width as usize {
                break;
            }
            vals[r.off as usize + c] = v;
            c += 1;
        }
    }
    if !explicit {
        if let Some(vm) = (*p).vm.as_ref() {
            vals = rules.pack(&vm.uniforms);
        }
    }
    let Ok(prog) = Program::parse(&(*p).bytes[..(*p).len]) else {
        return reply_msg(&fx_error("no_effect", "no effect loaded on that deck"), out, cap);
    };
    // Overwrite in place by name, else the first free index.
    let slot = kp_find(key, name).or_else(|| (0..kp::MAX_KEYPOINTS).find(|&n| kp_read(key, n).is_none()));
    let Some(n) = slot else {
        return reply_msg(&fx_error("keypoint_full", "16 keypoints per effect; delete one first"), out, cap);
    };
    let io = &mut *addr_of_mut!(KP_IO);
    let len = match kp::encode_record(name, prog.manifest, rules, &vals, io) {
        Ok(len) => len,
        Err(_) => return reply_msg(&fx_error("bad_keypoint", "keypoint does not encode"), out, cap),
    };
    let (f, fl) = kp_file(key, n);
    match KP_WRITE.map_or(-1, |w| w(f.as_ptr(), fl, io.as_ptr(), len)) {
        effect_store::WRITE_OK => {}
        effect_store::WRITE_NO_SPACE => {
            return reply_msg(&fx_error("keypoint_no_space", "the lamp's storage is too full for another look"), out, cap);
        }
        _ => return reply_msg(&fx_error("no_store", "keypoint write failed"), out, cap),
    }
    (*p).morph.invalidate();
    let id = (*p).effect_id();
    kp_list_reply(d, key, id, on_deck, out, cap)
}

unsafe fn handle_delete_keypoint(frame: &[u8], out: *mut u8, cap: usize) -> i32 {
    let Some(CArm::DeleteKeypoint(m)) = client_arm(frame) else {
        return reply_msg(&fx_error("bad_keypoint", "delete_keypoint is malformed"), out, cap);
    };
    let d = deck_index(m.deck());
    let (key, on_deck) = match kp_target(d, m.effect_id()) {
        Ok(t) => t,
        Err(e) => return reply_msg(&e, out, cap),
    };
    let Some(n) = kp_find(key, m.name().as_bytes()) else {
        return reply_msg(&fx_error("no_keypoint", "no keypoint by that name"), out, cap);
    };
    if let Some(rm) = KP_REMOVE {
        let (f, fl) = kp_file(key, n);
        rm(f.as_ptr(), fl);
    }
    for dd in 0..N_DECKS {
        if let Some(p) = deck(dd) {
            (*p).morph.invalidate();
        }
    }
    let id = kp_effect_id(m.effect_id(), on_deck, d);
    kp_list_reply(d, key, id, on_deck, out, cap)
}

unsafe fn handle_get_keypoint(frame: &[u8], out: *mut u8, cap: usize) -> i32 {
    let Some(CArm::GetKeypoint(m)) = client_arm(frame) else {
        return reply_msg(&fx_error("bad_keypoint", "get_keypoint is malformed"), out, cap);
    };
    let d = deck_index(m.deck());
    let (key, on_deck) = match kp_target(d, m.effect_id()) {
        Ok(t) => t,
        Err(e) => return reply_msg(&e, out, cap),
    };
    let Some(n) = kp_find(key, m.name().as_bytes()) else {
        return reply_msg(&fx_error("no_keypoint", "no keypoint by that name"), out, cap);
    };
    let Some(len) = kp_read(key, n) else {
        return reply_msg(&fx_error("no_keypoint", "no keypoint by that name"), out, cap);
    };
    let rec = &(*addr_of!(KP_IO))[..len];
    let Ok(info) = kp::record_info(rec) else {
        return reply_msg(&fx_error("no_keypoint", "keypoint record is corrupt"), out, cap);
    };
    let id = kp_effect_id(m.effect_id(), on_deck, d);
    let rules = on_deck.map(|p| &(*p).morph.rules);
    let stale = rules.is_some_and(|r| r.manifest_hash != info.manifest_hash);
    // A full keypoint (32 uniforms, by name AND by slot) can outgrow a 2 KiB
    // reply buffer: then the by-slot copy is dropped (the client resolves names
    // through the manifest it already has).
    let r = kp_keypoint_reply(out, cap, id, n, info.name, stale, rec, rules);
    if r >= 0 {
        return r;
    }
    let r = kp_keypoint_reply(out, cap, id, n, info.name, stale, rec, None);
    if r >= 0 {
        return r;
    }
    reply_msg(&fx_error("too_large", "keypoint exceeds the reply buffer"), out, cap)
}

#[allow(clippy::too_many_arguments)]
unsafe fn kp_keypoint_reply(
    out: *mut u8,
    cap: usize,
    id: &str,
    n: usize,
    name: &[u8],
    stale: bool,
    rec: &[u8],
    rules: Option<&kp::Rules>,
) -> i32 {
    write_arm(out, cap, 23, |w| {
        w.bytes(1, id.as_bytes());
        w.uint(2, n as u64);
        w.bytes(3, name);
        if stale {
            w.uint(4, 1);
        }
        let _ = kp::for_each_value(rec, |uname, v| w.value_msg(5, ValueKey::Name(uname), v));
        if let Some(r) = rules {
            let _ = kp::for_each_value(rec, |uname, v| {
                if let Some(rule) = r.by_name(uname) {
                    if rule.width as usize == v.len() {
                        w.value_msgs(6, rule.slot as u32, v);
                    }
                }
            });
        }
    })
}

unsafe fn handle_blend_keypoints(frame: &[u8]) -> pb::ServerMessage {
    KP_COMMIT = false;
    let Some(CArm::BlendKeypoints(m)) = client_arm(frame) else {
        return fx_error("bad_keypoint", "blend_keypoints is malformed");
    };
    let d = deck_index(m.deck());
    FX_LAST_DECK = d as u32;
    let (key, on_deck) = match kp_target(d, None) {
        Ok(t) => t,
        Err(e) => return e,
    };
    let Some(p) = on_deck else {
        return fx_error("no_effect", "no effect loaded on that deck");
    };
    let mut names: [&[u8]; kp::MAX_BLEND] = [b""; kp::MAX_BLEND];
    let mut weights = [0.0f32; kp::MAX_BLEND];
    let mut n = 0;
    for kw in m.weights() {
        if n >= kp::MAX_BLEND {
            return fx_error("bad_keypoint", "at most 4 keypoints per blend");
        }
        names[n] = kw.name().as_bytes();
        weights[n] = if kw.weight().is_finite() { kw.weight() } else { 0.0 };
        n += 1;
    }
    if n == 0 || !weights[..n].iter().any(|w| *w > 0.0) {
        return fx_error("bad_keypoint", "blend needs a keypoint with a positive weight");
    }
    let morph = &mut (*p).morph;
    // The fader path: the same names as last time reuse the cached sources (no
    // flash read per fader tick).
    if !morph.cached(key, &names[..n]) {
        morph.begin_sources(key);
        for name in &names[..n] {
            let Some(len) = kp_find(key, name).and_then(|i| kp_read(key, i)) else {
                morph.invalidate();
                return fx_error("no_keypoint", "no keypoint by that name");
            };
            let mut vals = kp::UNSET;
            if kp::decode_record(&(*addr_of!(KP_IO))[..len], &morph.rules, &mut vals).is_err() {
                morph.invalidate();
                return fx_error("no_keypoint", "keypoint record is corrupt");
            }
            morph.push_source(name, &vals);
        }
    }
    let Some(vm) = (*p).vm.as_mut() else {
        return fx_error("no_effect", "no effect loaded on that deck");
    };
    let live = morph.rules.pack(&vm.uniforms);
    let seconds = if m.seconds().is_finite() { m.seconds().min(3600.0) } else { 0.0 };
    if let Some(v) = morph.start(&live, &weights[..n], seconds, m.color_mode()) {
        morph.rules.unpack(&v, |slot, vals| vm.set_uniform(slot as usize, vals));
    }
    KP_COMMIT = m.commit().unwrap_or(false) && d == DECK_A_IDX;
    KP_COMMIT_DECK = d;
    player().playback_reply()
}

/// Whether the blend_keypoints just handled asked to persist its target.
///
/// # Safety
/// Single firmware thread, after `lm_player_handle`.
#[no_mangle]
pub unsafe extern "C" fn lm_kp_commit() -> bool {
    KP_COMMIT
}

/// Encode the last blend's TARGET values as a deck-A `set_uniforms` ClientMessage
/// frame into `out` — what main.cpp persists for a committed blend (boot replays
/// it like any set_uniforms). Returns the length, or -2 when it doesn't fit.
///
/// # Safety
/// `out` must point to `cap` writable bytes; single firmware thread.
#[no_mangle]
pub unsafe extern "C" fn lm_kp_commit_frame(out: *mut u8, cap: usize) -> i32 {
    let Some(p) = deck(KP_COMMIT_DECK) else { return -1 };
    let target = (*p).morph.target();
    let rules = &(*p).morph.rules;
    write_arm(out, cap, ARM_SET_UNIFORMS, |w| {
        rules.unpack(&target, |slot, vals| w.value_msgs(1, slot as u32, vals));
    })
}

fn fx_error(code: &str, message: &str) -> pb::ServerMessage {
    let mut e = pb::Error::default();
    let _ = e.r#code.push_str(code);
    let _ = e.r#message.push_str(message);
    pb::ServerMessage { r#msg: Some(pb::ServerMessage_::Msg::Error(e)) }
}

// -- perf-monitoring protocol handlers ---------------------------------------

/// The C6's CPU clock (cycles → ms conversion factor, carried in the report so
/// the app never hardcodes it). The bring-up image runs the C6 at 160 MHz.
/// TODO(hw): read this from the SoC (esp_clk_cpu_freq / rtc_clk_cpu_freq_get)
/// via a C++-provided value instead of the constant, in case a build downclocks.
#[cfg(not(lm_cpu_400m))]
const PERF_CPU_HZ: u32 = 160_000_000;
// The ESP32-P4 (its BUILD passes --cfg lm_cpu_400m): the cycle counter runs at 400 MHz.
#[cfg(lm_cpu_400m)]
const PERF_CPU_HZ: u32 = 400_000_000;

// The per-frame overrun budget is no longer a fixed 33 ms: with the framerate
// autoscaler (FUG-82) it tracks the live target, budget_cycles = cpu_hz /
// current_fps (lm_fps_budget_cycles, build_perf_report).

/// set_perf: store the tier + push interval. Reply is an immediate PerfReport
/// (current window), like get_perf_report — so opening the panel gets one
/// synchronously. FULL flips on Tier-1 counting; OFF/BASIC skip it.
unsafe fn handle_set_perf(frame: &[u8]) -> pb::ServerMessage {
    // SetPerf { Mode mode = 1; uint32 interval_ms = 2; } (absent = OFF / 0).
    let (mode, interval) = match client_arm(frame) {
        Some(CArm::SetPerf(m)) => (m.mode() as u32, m.interval_ms()),
        _ => (PERF_OFF, 0),
    };
    PERF_MODE = if mode > PERF_FULL { PERF_FULL } else { mode };
    PERF_INTERVAL_MS = interval;
    // OFF clears the accumulated ring so a later BASIC/FULL starts clean.
    if PERF_MODE == PERF_OFF {
        perf_reset_ring();
    }
    build_perf_report()
}

/// set_jit: toggle the on-device JIT (FUG-125 debug/bench control). Takes effect
/// on the NEXT `lm_fx_load` (matching `lm_fx_set_jit_enabled`), so the caller
/// re-submits the effect — the HITL fx_bench sends this before submit_effect to
/// pin the interpreter (off) vs the JIT (on) for its two golden sets against the
/// SAME flashed firmware. Fire-and-forget: no reply, and message ordering on the
/// single-threaded player guarantees it lands before the following submit_effect.
unsafe fn handle_set_jit(frame: &[u8]) {
    // proto3 omits a `false` bool from the wire, so `set_jit(enabled=false)` is an
    // EMPTY body. Default to false and assign AFTER the walk (like handle_set_perf)
    // so an absent field correctly DISABLES the JIT — assigning only inside the
    // match arm would leave a set_jit(false) as a no-op at the default (on).
    let enabled = match client_arm(frame) {
        Some(CArm::SetJit(m)) => m.enabled(),
        _ => false,
    };
    FX_JIT_ENABLED = enabled;
}

/// get_perf_report: roll up the ring window + drain the tail into a PerfReport.
unsafe fn handle_get_perf_report() -> pb::ServerMessage {
    build_perf_report()
}

/// Build a PerfReport: the rolling-window summary over all buffered samples,
/// the since-drain counters (reset here), identity (effect_id + fxb_hash +
/// cpu_hz + budget_cycles), heap, and the raw tail drained into `ticks` (bounded
/// by the field cap; the rest wait for the next poll — the ring buffers them).
unsafe fn build_perf_report() -> pb::ServerMessage {
    let ring = &mut *addr_of_mut!(PERF_RING);
    // Rolling window over everything currently buffered (summary is non-
    // destructive; the drain below is what empties the ring).
    let mut window_buf = [PerfSample::default(); PERF_RING_CAP];
    let mut wn = 0usize;
    while let Some(s) = ring.get(wn) {
        window_buf[wn] = *s;
        wn += 1;
    }
    let w = perf_rollup(&window_buf[..wn]);

    let id = core::str::from_utf8(&(*addr_of!(DECK_A.id))[..DECK_A.id_len]).unwrap_or("");
    // FUG-82: headroom is against the rung the autoscaler targets; current_fps
    // is the rate the effect really runs at (below the rung while it lags).
    let c = &*addr_of!(FPS);
    let mut r = pb::PerfReport {
        // Identity.
        r#fxb_hash: DECK_A.hash,
        r#cpu_hz: PERF_CPU_HZ,
        r#budget_cycles: PERF_CPU_HZ / c.rung_fps().max(1),
        r#current_fps: c.current_fps(),
        // Rolling window.
        r#frame_cycles_min: w.frame_min,
        r#frame_cycles_mean: w.frame_mean,
        r#frame_cycles_max: w.frame_max,
        r#update_cycles_mean: w.update_mean,
        r#shade_cycles_mean: w.shade_mean,
        r#show_cycles_mean: w.show_mean,
        // Since-drain counters (reset on drain).
        r#overruns: ring.overruns,
        r#dropped_frames: ring.dropped_frames,
        r#samples_dropped: ring.samples_dropped,
        // Memory (heap is read on the C++ side and pushed via lm_perf_set_heap;
        // the latest values ride here).
        r#heap_free: PERF_HEAP_FREE,
        r#heap_min_free: PERF_HEAP_MIN_FREE,
        r#heap_largest_free: PERF_HEAP_LARGEST_FREE,
        ..Default::default()
    };
    let _ = r.r#effect_id.push_str(id);
    ring.overruns = 0;
    ring.dropped_frames = 0;
    ring.samples_dropped = 0;
    // Raw tail: drain oldest-first until the ticks field is at capacity; any
    // remaining samples stay in the ring for the next poll (no loss).
    while r.r#ticks.len() < r.r#ticks.capacity() {
        let Some(s) = ring.pop() else { break };
        let t = pb::PerfFrame {
            r#seq: s.seq,
            r#update_cycles: s.update_cycles,
            r#shade_cycles: s.shade_cycles,
            r#frame_cycles: s.frame_cycles,
            r#show_cycles: s.show_cycles,
            r#led_count: s.led_count,
            r#instr_update: s.instr_update,
            r#instr_shade: s.instr_shade,
            r#stack_max: s.stack_max,
        };
        let _ = r.r#ticks.push(t);
    }
    pb::ServerMessage { r#msg: Some(pb::ServerMessage_::Msg::PerfReport(r)) }
}

/// Latest heap figures, refreshed by main.cpp before each ring push (the FFI
/// core has no ESP-IDF; the C++ side reads esp_get_free_heap_size et al.).
static mut PERF_HEAP_FREE: u32 = 0;
static mut PERF_HEAP_MIN_FREE: u32 = 0;
static mut PERF_HEAP_LARGEST_FREE: u32 = 0;

/// Reset the ring + its counters (fresh effect / mode change). Latched Tier-1
/// counters are cleared too so a stale count can't leak into the next frame.
unsafe fn perf_reset_ring() {
    *addr_of_mut!(PERF_RING) = PerfRing::new();
    FX_INSTR_UPDATE = 0;
    FX_INSTR_SHADE = 0;
    FX_STACK_MAX = 0;
}

// -- render-side accessors (pure reads; the FastLED loop polls these) --------

/// Mapping-pattern timing, all INTEGER (the render loop touches no f64):
/// writes epoch_ms (i64), bit_period_us (u32), cycle_frames, led_count. False
/// when no capture is active. Absolute frame index at player-clock ms `t` is
/// `((t - epoch_ms) * 1000) / bit_period_us`.
///
/// # Safety
/// The pointer arguments must be null or point to writable/readable memory
/// of the documented size, and the global player must have been initialized
/// by [`lm_player_init`] and not be called reentrantly.
#[no_mangle]
pub unsafe extern "C" fn lm_pattern_timing(
    epoch_ms: *mut i64,
    bit_period_us: *mut u32,
    cycle_frames: *mut u32,
    led_count: *mut u32,
) -> bool {
    match player().pattern_timing() {
        Some((epoch, period_us, frames, leds)) => {
            *epoch_ms = epoch;
            *bit_period_us = period_us;
            *cycle_frames = frames;
            *led_count = leds;
            true
        }
        None => false,
    }
}

/// End the active mapping pattern if its auto-stop deadline (start_mapping's
/// stop_after_ms) has passed; the frame loop calls this, under the player
/// lock, before lm_pattern_timing. True when it just stopped.
#[no_mangle]
pub unsafe extern "C" fn lm_pattern_expire(now_ms: i64) -> bool {
    player().expire_pattern(now_ms)
}

/// Record that the frame loop just pushed mapping-pattern frame `seq` (the
/// absolute frame index since the pattern epoch, before the cycle modulo) to
/// the LEDs at player monotonic clock `t_mono_us` (raw micros(), integer µs).
/// Buffered for the phone to drain via get_frame_timing (stutter diagnosis).
/// Cheap ring write — call it unconditionally right after the strip update.
///
/// # Safety
/// The global player must have been initialized by [`lm_player_init`] and
/// this must not be called reentrantly (single firmware thread).
#[no_mangle]
pub unsafe extern "C" fn lm_pattern_frame_shown(seq: u32, t_mono_us: u32) {
    player().record_frame_shown(seq, t_mono_us);
}

/// The color LED `led` shows at mapping-pattern frame `seq` — the ABSOLUTE
/// frame since the pattern epoch (the rolling stride needs it; the code is
/// reduced modulo cycle_frames inside). False when no capture is active.
///
/// # Safety
/// The pointer arguments must be null or point to writable/readable memory
/// of the documented size, and the global player must have been initialized
/// by [`lm_player_init`] and not be called reentrantly.
#[no_mangle]
pub unsafe extern "C" fn lm_pattern_color(led: u32, seq: u32, rgb: *mut u8) -> bool {
    match player().pattern_color(led, seq) {
        Some((r, g, b)) => {
            *rgb = r;
            *rgb.add(1) = g;
            *rgb.add(2) = b;
            true
        }
        None => false,
    }
}

/// The color LED `led` shows under the latched counting pattern (blocks
/// paint, everything else off). False when no counting pattern is latched.
///
/// # Safety
/// The pointer arguments must be null or point to writable/readable memory
/// of the documented size, and the global player must have been initialized
/// by [`lm_player_init`] and not be called reentrantly.
#[no_mangle]
pub unsafe extern "C" fn lm_counting_color(led: u32, rgb: *mut u8) -> bool {
    match player().counting_color(led) {
        Some((r, g, b)) => {
            *rgb = r;
            *rgb.add(1) = g;
            *rgb.add(2) = b;
            true
        }
        None => false,
    }
}

/// Highest LED the latched counting pattern lights + 1 (0 when none). The frame
/// loop transmits exactly this many LEDs for the calibration pattern.
///
/// # Safety
/// The global player must have been initialized by [`lm_player_init`] and
/// this must not be called reentrantly (single firmware thread).
#[no_mangle]
pub unsafe extern "C" fn lm_counting_len() -> u32 {
    player().counting_len()
}

/// The wire color order for the counting probe's pixels: writes the 3-byte
/// source-index permutation (R=0, G=1, B=2) into `perm`. This is the probe's
/// OWN order — independent of the committed per-channel color order — so the
/// color-order test drives the strip raw (identity) or through a previewed
/// candidate without touching the persisted config. Identity when none latched.
///
/// # Safety
/// The pointer arguments must be null or point to writable/readable memory
/// of the documented size, and the global player must have been initialized
/// by [`lm_player_init`] and not be called reentrantly.
#[no_mangle]
pub unsafe extern "C" fn lm_counting_color_order(perm: *mut u8) {
    let p = player().counting_color_order();
    *perm = p[0];
    *perm.add(1) = p[1];
    *perm.add(2) = p[2];
}

/// The hardware output channel the latched counting pattern paints (its block
/// indices are relative to that channel's strip start); 0 when none latched.
///
/// # Safety
/// The global player must have been initialized by [`lm_player_init`] and
/// this must not be called reentrantly (single firmware thread).
#[no_mangle]
pub unsafe extern "C" fn lm_counting_channel() -> u32 {
    player().counting_channel()
}

/// The LED count for `channel` (set_hardware_config / set_led_count, or the
/// boot seed); -1 when unset.
///
/// # Safety
/// The global player must have been initialized by [`lm_player_init`] and
/// this must not be called reentrantly (single firmware thread).
#[no_mangle]
pub unsafe extern "C" fn lm_led_count(channel: u32) -> i32 {
    match player().led_count(channel as usize) {
        Some(n) => n as i32,
        None => -1,
    }
}

/// Number of LEDs in the stored map; 0 when none stored.
///
/// # Safety
/// The global player must have been initialized by [`lm_player_init`] and
/// this must not be called reentrantly (single firmware thread).
#[no_mangle]
pub unsafe extern "C" fn lm_map_len() -> u32 {
    (*addr_of!(MAP_META)).as_ref().map_or(0, |(_, c)| *c)
}

/// The render position of LED `index`: id + xyz (meters). The map is
/// flash-backed — only positions are resident (FX_LED_POS); id == index (the
/// render is index-based). An LED the map left unmapped reports its position
/// interpolated from its mapped neighbours (see fill_unmapped), so it still
/// shades sensibly. False out of range.
///
/// # Safety
/// The pointer arguments must be null or point to writable/readable memory
/// of the documented size, and the global player must have been initialized
/// by [`lm_player_init`] and not be called reentrantly.
#[no_mangle]
pub unsafe extern "C" fn lm_map_led(index: u32, id: *mut u32, xyz: *mut f32) -> bool {
    let len = (*addr_of!(MAP_META)).as_ref().map_or(0, |(_, c)| *c);
    let i = index as usize;
    if index >= len || i >= fx_cap() {
        return false;
    }
    let pos = pos_get(i);
    *id = index;
    *xyz = pos[0];
    *xyz.add(1) = pos[1];
    *xyz.add(2) = pos[2];
    true
}

// -- effects VM FFI (fx_vm) ---------------------------------------------------
// Single-threaded, like the rest of this file: the render task and the message
// handler both call these under the C++ player_mutex.

/// Rebuild the room transform + room box from the stored map and the player's
/// pose: room = t + R(q) * (scale * pos). Unposed, only the box is derived (this
/// fixture's own map box), since led.room then reads led.pos.
// Cold (once per map/pose change): out of the per-frame update's hot code.
#[cold]
#[inline(never)]
unsafe fn fx_rebuild_room() {
    FX_ROOM_READY = true;
    let p = player();
    FX_ROOM_GEN = p.fixture_pose_gen();
    let len = (*addr_of!(MAP_META)).as_ref().map_or(0, |(_, c)| *c as usize).min(fx_cap());
    let pose = p.fixture_pose();
    FX_ROOM_POSED = pose.is_some();
    // Rotation matrix from the (normalized) quaternion; identity when unposed.
    let (t, q, sc) = match pose {
        Some(ps) => (
            [ps.r#translation[0], ps.r#translation[1], ps.r#translation[2]],
            [ps.r#rotation[0], ps.r#rotation[1], ps.r#rotation[2], ps.r#rotation[3]],
            ps.r#scale,
        ),
        None => ([0.0; 3], [0.0, 0.0, 0.0, 1.0], 1.0),
    };
    let [x, y, z, w] = q;
    let r = [
        [1.0 - 2.0 * (y * y + z * z), 2.0 * (x * y - z * w), 2.0 * (x * z + y * w)],
        [2.0 * (x * y + z * w), 1.0 - 2.0 * (x * x + z * z), 2.0 * (y * z - x * w)],
        [2.0 * (x * z - y * w), 2.0 * (y * z + x * w), 1.0 - 2.0 * (x * x + y * y)],
    ];
    let mut m = [[0.0f32; 3]; 3];
    for k in 0..3 {
        for j in 0..3 {
            m[k][j] = sc * r[k][j];
        }
    }
    *addr_of_mut!(FX_ROOM_M) = m;
    *addr_of_mut!(FX_ROOM_T) = t;
    let mut mn = [f32::INFINITY; 3];
    let mut mx = [f32::NEG_INFINITY; 3];
    for i in 0..len {
        if led_mapped(i) {
            let o = room_of(pos_get(i));
            for k in 0..3 {
                mn[k] = mn[k].min(o[k]);
                mx[k] = mx[k].max(o[k]);
            }
        }
    }
    // The host's room box (the union over every fixture) wins over our own.
    if let Some(ps) = pose.filter(|ps| ps.r#room_min.len() == 3 && ps.r#room_max.len() == 3) {
        mn.copy_from_slice(&ps.r#room_min);
        mx.copy_from_slice(&ps.r#room_max);
    }
    for k in 0..3 {
        FX_ROOM_MIN[k] = if mn[k].is_finite() { mn[k] } else { 0.0 };
        FX_ROOM_MAX[k] = if mx[k].is_finite() { mx[k] } else { 0.0 };
        FX_ROOM_MIN_FIX[k] = q16_16(FX_ROOM_MIN[k]);
        FX_ROOM_MAX_FIX[k] = q16_16(FX_ROOM_MAX[k]);
    }
}

/// A map position in the room frame under the current pose (FX_ROOM_M/T).
#[inline]
unsafe fn room_of(v: [f32; 3]) -> [f32; 3] {
    let m = &*addr_of!(FX_ROOM_M);
    let t = &*addr_of!(FX_ROOM_T);
    [
        t[0] + m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2],
        t[1] + m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2],
        t[2] + m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2],
    ]
}

/// The room pose's change generation (set_fixture_pose), polled after each
/// message like lm_color_correction_gen: on a bump the firmware persists the
/// request (when `lm_fixture_pose_commit`).
///
/// # Safety
/// Single firmware thread, under the player mutex.
#[no_mangle]
pub unsafe extern "C" fn lm_fixture_pose_gen() -> u32 {
    player().fixture_pose_gen()
}

/// Whether the last set_fixture_pose asked to be persisted (commit, unset = true).
///
/// # Safety
/// Single firmware thread, under the player mutex.
#[no_mangle]
pub unsafe extern "C" fn lm_fixture_pose_commit() -> bool {
    player().fixture_pose_commit()
}

/// The room pose for the mesh topology (main.cpp `lm_mesh_pose_fill`): 0 = unposed, 1 =
/// posed with `t` (3 floats, m), `q` (4 floats, x y z w) and the room name's bytes (cut to
/// `room_cap`) in `room`, its length in `*room_len`. Scale and the room box are not reported.
/// A copy of a few floats: called on loopTask only when [`lm_fixture_pose_gen`] moved.
///
/// # Safety
/// Single firmware thread (the task that handles messages, which is the only writer of the
/// pose); `t` and `q` point at 3 and 4 floats, `room` at `room_cap` bytes.
#[no_mangle]
pub unsafe extern "C" fn lm_fixture_pose_get(t: *mut f32, q: *mut f32, room: *mut u8, room_cap: u32, room_len: *mut u32) -> i32 {
    *room_len = 0;
    let Some(p) = player().fixture_pose() else { return 0 };
    let tt = core::slice::from_raw_parts_mut(t, 3);
    let qq = core::slice::from_raw_parts_mut(q, 4);
    tt.copy_from_slice(&[0.0; 3]);
    qq.copy_from_slice(&[0.0, 0.0, 0.0, 1.0]);
    if p.r#translation.len() == 3 {
        tt.copy_from_slice(&p.r#translation);
    }
    if p.r#rotation.len() == 4 {
        qq.copy_from_slice(&p.r#rotation);
    }
    let name = p.r#room.as_bytes();
    let n = name.len().min(room_cap as usize);
    core::slice::from_raw_parts_mut(room, n).copy_from_slice(&name[..n]);
    *room_len = n as u32;
    1
}

/// The shared effect-time epoch (set_time_base, device-clock ms): writes it to
/// `*epoch_ms` and returns true when one is set. The render loop then derives the
/// effect's `time` as (now - epoch) / 1000 so fixtures animate in step.
///
/// # Safety
/// `epoch_ms` points to a writable i64; under the player mutex.
#[no_mangle]
pub unsafe extern "C" fn lm_time_base(epoch_ms: *mut i64) -> bool {
    match player().time_base_ms() {
        Some(t) if !epoch_ms.is_null() => {
            *epoch_ms = t;
            true
        }
        _ => false,
    }
}

/// Set (or clear) the shared time base from the mesh's show epoch (mesh M4,
/// docs/design/mesh.md §6.3): the same effect as a set_time_base from the app, plus
/// moving the queued apply_at changes by `shift_ms` when mesh time slewed under them
/// (same generation), so each still lands on its frame.
///
/// # Safety
/// Under the player mutex (main.cpp `lm_mesh_tb`).
#[no_mangle]
pub unsafe extern "C" fn lm_time_base_put(epoch_ms: i64, set: bool, shift_ms: i64) {
    player().set_time_base_ms(if set { Some(epoch_ms) } else { None });
    if shift_ms != 0 {
        (*addr_of_mut!(SCHED)).shift(shift_ms);
        xf_glide_shift(shift_ms);
        // The staged effect load moves with them: its start values (set_uniforms{effect_id})
        // wait in SCHED for the load's frame by due time, so a load left on the old base
        // let a 1 ms slew pop them a frame boundary BEFORE the load, onto the outgoing
        // effect, which drops them (mesh_effect's cue: one member kept its defaults).
        if let Some(s) = (*addr_of_mut!(STAGED)).as_mut() {
            if s.due != HELD {
                s.due = s.due.saturating_add(shift_ms);
            }
        }
    }
}

/// The previous effect frame's `now - epoch` (ms, >= 0) under the shared time base,
/// for update()'s dt ([`lm_fx_clock`]); None off the time base.
static mut FX_TB_PREV_SINCE: Option<i64> = None;

/// This frame's `Frame::ticks` (D-684), set by [`lm_fx_clock`]: on the time base
/// [`time_base_ticks`] of `now - epoch`; off it the running (wrapping) sum of the
/// local dt ticks. Either way its change from one frame to the next is the
/// frame's `dt_fix` while the clock runs on, which is what `phase_sync()` checks.
static mut FX_CLOCK_TICKS: u32 = 0;

/// The shared time base's elapsed time `since_ms` (= now - epoch) as whole
/// Q16.16 ticks, wrapping at 2^32 (every 65536 s, ~18.2 h): the tick count whose
/// differences are [`time_base_frame`]'s dt, and 0 before the epoch (time is
/// held at 0 there). `phase_sync()` seeds a phase from it (D-684); the wrap is
/// invisible to it because a wrapping 32-bit product only depends on its
/// factors mod 2^32.
pub fn time_base_ticks(since_ms: i64) -> u32 {
    if since_ms <= 0 {
        return 0;
    }
    ((since_ms as i128) << 16).div_euclid(1000) as u32
}

/// Off the time base: the sub-tick remainder of the local frame periods so far, in
/// 1/1000 of a Q16.16 tick ([`local_dt_ticks`]).
static mut FX_LOCAL_TICK_REM: u32 = 0;

/// update()'s dt off the shared time base, as whole Q16.16 ticks (2^-16 s): the
/// frame's `wall_dt_ms` plus the remainder `rem` carried from earlier frames, so
/// the ticks sum to the local elapsed ms exactly (like [`time_base_frame`]'s on
/// the time base). A plain `ms / 1000` loses its sub-tick part in `dt_fix` every
/// frame, which an exact `phase_step()` phase would then integrate (D-678).
/// Returns (ticks, new remainder).
pub fn local_dt_ticks(wall_dt_ms: u32, rem: u32) -> (u32, u32) {
    let x = wall_dt_ms as u64 * 65_536 + rem as u64;
    ((x / 1000) as u32, (x % 1000) as u32)
}

/// A shared-time-base frame whose `now - epoch` moved further than its wall-clock
/// frame period plus this (ms) is a re-align, not elapsed time: update() gets the
/// wall period instead of fast-forwarding its integrators by the jump.
pub const TB_JUMP_SLACK_MS: i64 = 250;

/// Effect `time` and update()'s `dt` (seconds) for one frame on the shared time
/// base (docs/design/synced-show.md, "Stateful effects"). `since_ms` = now - epoch
/// this frame, `prev_since_ms` = the last frame's (None: first frame on the base),
/// `wall_dt_ms` = the frame period main.cpp measured.
///
/// time = since / 1000 (held at 0 before the epoch), as before. dt is the change
/// in that time since the last frame — not the local crystal's frame period — so
/// an effect that integrates (`phase += dt * speed`) accumulates the same deltas
/// on every player: a drift-correcting epoch nudge (1-2 ms) moves its phase the
/// way it moves `time`, and players stay in step instead of each integrating its
/// own ppm. A step back (epoch moved later by more than the frame) holds (dt = 0)
/// rather than running integrators backwards; a jump forward by more than the
/// frame + [`TB_JUMP_SLACK_MS`] (a re-align) gets the wall period.
///
/// dt is a whole number of Q16.16 ticks (2^-16 s), the difference of the shared
/// time's tick counts: exact in f32 AND in the VM's `dt_fix` mirror, and the sum
/// over frames telescopes to the elapsed shared time. (A plain `ms / 1000` would
/// lose its sub-tick remainder in `fixed(dt)` every frame — ~1 s/hour at 30 fps,
/// different at each player's frame rate.)
pub fn time_base_frame(prev_since_ms: Option<i64>, since_ms: i64, wall_dt_ms: u32) -> (f32, f32) {
    if since_ms <= 0 {
        return (0.0, 0.0);
    }
    // Q16.16 ticks of `ms` milliseconds, floored.
    let ticks = |ms: i64| (ms << 16).div_euclid(1000);
    let time = since_ms as f32 / 1000.0;
    let wall = wall_dt_ms as i64;
    let dt_ticks = match prev_since_ms {
        None => ticks(since_ms) - ticks(since_ms - wall.min(since_ms)),
        Some(p) => {
            let p = p.max(0);
            let d = since_ms - p;
            if d < 0 {
                0
            } else if d > wall + TB_JUMP_SLACK_MS {
                ticks(wall)
            } else {
                ticks(since_ms) - ticks(p)
            }
        }
    };
    (time, dt_ticks as f32 / 65536.0)
}

/// The render loop's effect clock on the shared time base: when one is set,
/// overwrite `*time_s` / `*dt_s` with [`time_base_frame`] (now = millis(),
/// `wall_dt_ms` = this frame's measured period) and return true; else keep the
/// local clock's `*time_s`, set `*dt_s` to `wall_dt_ms` as whole Q16.16 ticks
/// ([`local_dt_ticks`]) and return false.
///
/// # Safety
/// Render task, under the player mutex; `time_s` / `dt_s` writable.
#[no_mangle]
pub unsafe extern "C" fn lm_fx_clock(now_ms: i64, wall_dt_ms: u32, time_s: *mut f32, dt_s: *mut f32) -> bool {
    let Some(epoch) = player().time_base_ms() else {
        FX_TB_PREV_SINCE = None;
        // The local clock: keep `time`, hand update() the frame period as whole
        // ticks with the remainder carried (exact `dt_fix`).
        if !dt_s.is_null() {
            let (ticks, rem) = local_dt_ticks(wall_dt_ms, FX_LOCAL_TICK_REM);
            FX_LOCAL_TICK_REM = rem;
            FX_CLOCK_TICKS = FX_CLOCK_TICKS.wrapping_add(ticks);
            *dt_s = ticks as f32 / 65536.0;
        }
        return false;
    };
    if time_s.is_null() || dt_s.is_null() {
        return false;
    }
    let since = now_ms - epoch;
    let (t, dt) = time_base_frame(FX_TB_PREV_SINCE, since, wall_dt_ms);
    FX_TB_PREV_SINCE = Some(since.max(0));
    FX_CLOCK_TICKS = time_base_ticks(since);
    *time_s = t;
    *dt_s = dt;
    true
}

/// Rebuild [`FX_LED_TOPO`] from the stored map + topology (in map-index order),
/// deriving each LED's segment index, normalized arclength and junction flag
/// from its [`StoredAssociation`]. Cheap to call every frame — it early-returns
/// via [`FX_TOPO_READY`] unless a map/topology upload invalidated the cache.
/// With no topology stored, every entry stays `NONE` (seg = -1), so unmapped
/// LEDs read `led.seg == -1` and topology-aware effects fall back gracefully.
// Cold (once per map/pose change): out of the per-frame update's hot code.
#[cold]
#[inline(never)]
unsafe fn fx_rebuild_topo() {
    // UV bounds for led.uv — map-derived (independent of topology). Gated by its
    // OWN flag so a topology upload doesn't recompute it and, crucially, a map
    // upload doesn't re-trigger the topology resolve below.
    if !FX_UV_READY {
        FX_UV_READY = true;
        let len = (*addr_of!(MAP_META))
            .as_ref()
            .map_or(0, |(_, c)| *c as usize)
            .min(fx_cap());
        let mut mn = [f32::INFINITY; 2];
        let mut mx = [f32::NEG_INFINITY; 2];
        // Measured LEDs only (interpolated ones lie inside their hull anyway).
        for p in (0..len).filter(|&i| led_mapped(i)).map(|i| pos_get(i)) {
            for k in 0..2 {
                mn[k] = mn[k].min(p[k]);
                mx[k] = mx[k].max(p[k]);
            }
        }
        for k in 0..2 {
            let range = mx[k] - mn[k];
            FX_UV_MIN[k] = if range.is_finite() { mn[k] } else { 0.0 };
            FX_UV_INV[k] = if range > 1e-6 { 1.0 / range } else { 0.0 };
        }
    }
    // The per-LED topology resolve: the streaming upload sink filled FX_LED_TOPO
    // with each LED's RAW segment_id (in `seg`) + foot/dperp; here we resolve seg
    // to a segment INDEX and derive s/branch/dist from the resident geometry.
    // Gated so it runs exactly once per topology upload — seg holds the id only
    // until this resolves it in place.
    if FX_TOPO_READY {
        return;
    }
    FX_TOPO_READY = true;
    let Some(topo) = (*addr_of!(GEOM)).as_ref() else {
        // No topology stored — clear any stale association entries.
        for e in topo_store().iter_mut() {
            *e = FxLedTopo::NONE;
        }
        return;
    };
    // Precompute which branch points are true junctions (degree >= 3). A branch
    // point's degree is how many segment endpoints (a or b) reference its id; a
    // pass-through has degree 2, a free end/terminal <= 1. Branch points are few.
    const MAX_BP: usize = 64;
    let mut junction = [false; MAX_BP];
    for (bi, bp) in topo.branch_points.iter().enumerate().take(MAX_BP) {
        let id = bp.id as i32;
        let mut deg = 0u32;
        for s in topo.segments.iter() {
            if s.a == id {
                deg += 1;
            }
            if s.b == id {
                deg += 1;
            }
        }
        junction[bi] = deg >= 3;
    }
    // True when branch-point id `bp_id` (a segment endpoint) is a junction.
    let is_junction = |bp_id: i32| -> bool {
        bp_id >= 0
            && topo
                .branch_points
                .iter()
                .position(|b| b.id as i32 == bp_id)
                .is_some_and(|bi| bi < MAX_BP && junction[bi])
    };
    // Geodesic distance field (led.dist): a node graph over branch points + one
    // leaf per free segment end; single-source Dijkstra from a deterministic
    // strand end (the first free end in segment order — a real terminal is a
    // free end, id -1 — else segment 0's 'a'). Each LED's raw distance is the
    // shorter of reaching endpoint a then walking foot_arclength, vs endpoint b
    // then the remainder; normalized 0..1 after the sweep. Node numbering:
    // branch-point index for a real endpoint, else n_bp + seg_idx*2 + side.
    // Mirrors web deriveLedTopology so the editor preview matches the device.
    const MAX_SEG: usize = 128;
    const MAX_NODES: usize = MAX_BP + 2 * MAX_SEG;
    let n_bp = topo.branch_points.len().min(MAX_BP);
    let n_seg = topo.segments.len().min(MAX_SEG);
    let node_of = |si: usize, side: usize| -> usize {
        let sg = &topo.segments[si];
        let bp = if side == 0 { sg.a } else { sg.b };
        if bp >= 0 {
            topo.branch_points
                .iter()
                .position(|b| b.id as i32 == bp)
                .map(|bi| bi.min(MAX_BP - 1))
                .unwrap_or(MAX_BP - 1)
        } else {
            n_bp + (si * 2 + side).min(2 * MAX_SEG - 1)
        }
    };
    let mut root = if n_seg > 0 { node_of(0, 0) } else { 0 };
    for si in 0..n_seg {
        let sg = &topo.segments[si];
        if sg.a < 0 {
            root = node_of(si, 0);
            break;
        }
        if sg.b < 0 {
            root = node_of(si, 1);
            break;
        }
    }
    let n_nodes = (n_bp + n_seg * 2).min(MAX_NODES);
    let mut node_dist = [f32::INFINITY; MAX_NODES];
    let mut seen = [false; MAX_NODES];
    if root < MAX_NODES {
        node_dist[root] = 0.0;
    }
    for _ in 0..n_nodes {
        let (mut u, mut best) = (usize::MAX, f32::INFINITY);
        for k in 0..n_nodes {
            if !seen[k] && node_dist[k] < best {
                best = node_dist[k];
                u = k;
            }
        }
        if u == usize::MAX {
            break;
        }
        seen[u] = true;
        for si in 0..n_seg {
            let (a, b, w) = (node_of(si, 0), node_of(si, 1), topo.segments[si].length);
            if a == u && node_dist[u] + w < node_dist[b] {
                node_dist[b] = node_dist[u] + w;
            }
            if b == u && node_dist[u] + w < node_dist[a] {
                node_dist[a] = node_dist[u] + w;
            }
        }
    }

    // Resolve each sink-filled entry in place: `seg` currently holds the raw
    // segment_id → map it to the segment INDEX, and derive s/branch/dist.
    // foot/dperp are kept. O(associations × segments), once per upload — and
    // lm_fx_shade's topology reads are then O(1) per frame.
    let cache = topo_store();
    let mut max_geo = 0.0f32;
    for e in cache.iter_mut() {
        if e.seg < 0 {
            continue; // no association
        }
        let seg_id = e.seg as u32; // TEMP raw id from the streaming sink
        let foot = e.s.get(); // TEMP foot from the streaming sink
        let Some(seg_idx) = topo.segments.iter().position(|s| s.id == seg_id) else {
            *e = FxLedTopo::NONE; // dangling association
            continue;
        };
        let seg = &topo.segments[seg_idx];
        let s_norm = if seg.length > 1e-6 { (foot / seg.length).clamp(0.0, 1.0) } else { 0.0 };
        // Near endpoint a (s≈0) or b (s≈1) AND that endpoint is a real junction.
        let near_a = foot <= FX_BRANCH_DIST_M;
        let near_b = (seg.length - foot) <= FX_BRANCH_DIST_M;
        let branch = (near_a && is_junction(seg.a)) || (near_b && is_junction(seg.b));
        let geo = if seg_idx < n_seg {
            let da = node_dist[node_of(seg_idx, 0)];
            let db = node_dist[node_of(seg_idx, 1)];
            let g = (da + foot).min(db + (seg.length - foot));
            if g.is_finite() {
                g
            } else {
                0.0
            }
        } else {
            0.0
        };
        if geo > max_geo {
            max_geo = geo;
        }
        e.seg = seg_idx as i16 | if branch { TOPO_BRANCH } else { 0 }; // resolve id → index
        e.s = F24::new(s_norm);
        e.dist = F24::new(geo);
    }
    // Normalize the raw geodesic distances to 0..1 (unassociated LEDs stay 0).
    if max_geo > 1e-6 {
        for e in cache.iter_mut() {
            e.dist = F24::new(e.dist.get() / max_geo);
        }
    }

    // (The caller pushes the graph to the decks' VMs — fx_push_graph_all — after
    // this frame is gone, so the two frames never stack.)
}

/// Push the topology graph to every loaded deck's VM.
// Cold (once per map/pose change): out of the per-frame update's hot code.
#[cold]
#[inline(never)]
unsafe fn fx_push_graph_all() {
    for d in 0..N_DECKS {
        if let Some(p) = deck(d) {
            if let Some(vm) = (*p).vm.as_mut() {
                fx_push_graph(vm);
            }
        }
    }
}

/// Hand `vm` the resident topology graph for the graph-query intrinsics
/// (agentic effects); an empty graph when no topology is stored. Compact node
/// ids: a real branch point keeps its index, each free end gets a fresh id after
/// the branch points (kept small so it stays under fx_vm::MAX_NODE). Segment
/// index i matches led.seg / ag.seg.
#[inline(never)]
unsafe fn fx_push_graph(vm: &mut FxVm) {
    let Some(topo) = (*addr_of!(GEOM)).as_ref() else {
        vm.set_graph(&[], &[], &[]);
        return;
    };
    const MAX_BP: usize = 64;
    const MAX_SEG: usize = 128;
    let n_bp = topo.branch_points.len().min(MAX_BP);
    let n_seg = topo.segments.len().min(MAX_SEG);
    {
        const G: usize = 64; // fx_vm::MAX_SEG
        let mut seg_len = [0.0f32; G];
        let mut seg_a = [-1i32; G];
        let mut seg_b = [-1i32; G];
        let ng = n_seg.min(G);
        let node_id = |bp: i32, next_free: &mut i32| -> i32 {
            if bp >= 0 {
                topo.branch_points
                    .iter()
                    .position(|b| b.id as i32 == bp)
                    .map(|i| i as i32)
                    .unwrap_or(-1)
            } else {
                let id = *next_free;
                *next_free += 1;
                id
            }
        };
        let mut next_free = n_bp as i32;
        for i in 0..ng {
            let seg = &topo.segments[i];
            seg_len[i] = seg.length;
            seg_a[i] = node_id(seg.a, &mut next_free);
            seg_b[i] = node_id(seg.b, &mut next_free);
        }
        vm.set_graph(&seg_len[..ng], &seg_a[..ng], &seg_b[..ng]);
    }
}

/// The per-invocation bounded-execution guard for the active budget + the
/// wall-time deadline flag.
unsafe fn fx_budget() -> Budget {
    Budget {
        instructions: FX_BUDGET,
        deadline: Some(&FX_DEADLINE as *const AtomicBool),
    }
}

/// Why a deck load failed (submit_effect maps these to its error codes).
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum FxLoadError {
    /// The `.fxb` exceeds FX_MAX_BYTES.
    TooLarge,
    /// The two decks' buffers don't fit the shared FX_ARENA together.
    ArenaFull,
    /// Not a valid `.fxb`.
    Bad,
}

/// LED-arity buffers are sized for at least this many LEDs: the LED cap before
/// it grew to 1024 per channel, so an effect that loaded then still loads (and
/// reserves the same deck-B slice) whatever the strip.
const FX_ARENA_LED_FLOOR: usize = 512;

/// LED count an effect's LED-arity buffers are sized for: the stored map / the
/// configured strip (whichever is longer), at least [`FX_ARENA_LED_FLOOR`], at
/// most the cap. Sizing them for the 2048-LED cap would make one f32 vec3 trail
/// fill the whole 24 KB arena; sizing them for the strip that's there keeps
/// short-strip effects loading exactly as before. A map that later outgrows a
/// deck-B slice only degrades that deck (the VM bounds every buffer access:
/// reads past the slice give 0, writes are dropped) — deck A always owns
/// everything deck B doesn't reserve.
unsafe fn fx_arena_leds() -> usize {
    let map = (*addr_of!(MAP_META)).as_ref().map_or(0, |(_, c)| *c as usize);
    let strip = (*addr_of!(PLAYER)).as_ref().map_or(0, |p| {
        (0..ledmapper_player::HW_CHANNELS).map(|c| p.led_count(c).unwrap_or(0) as usize).sum()
    });
    map.max(strip).clamp(FX_ARENA_LED_FLOOR.min(FX_TOPO_CAP), FX_TOPO_CAP)
}

/// Arena bytes a program's buffers need for [`fx_arena_leds`] LEDs, rounded up
/// to a word.
fn arena_need(prog: &Program) -> usize {
    (prog.arena_bytes(unsafe { fx_arena_leds() }) + 3) & !3
}

/// Bind deck `p`'s VM to its slice of FX_ARENA (no zeroing), keeping its link region.
unsafe fn bind_arena(p: *mut DeckState) {
    bind_arena_src(p, None);
}

/// Bind deck `p`'s VM to its slice of FX_ARENA (no zeroing). The slice is
/// `[buffers][link region][memo cache]`: the buffers' need first; then the LED-groups
/// link region (gm.rs), baked from `src` when given, else kept (moved if the buffers'
/// end moved); then the per-LED memo cache takes the largest group prefix (for
/// FX_MEMO_LEDS LEDs) that fits in what is left, carved from the END of the slice. With
/// no link region the buffers keep everything in front of the cache (all of the slice
/// when there is no cache, exactly as before). (Re)binding the cache empties it.
unsafe fn bind_arena_src(p: *mut DeckState, src: Option<gm::Src<'_>>) {
    let (o, n) = ((*p).arena_off, (*p).arena_len);
    let bytes = core::slice::from_raw_parts((*p).bytes.as_ptr(), (*p).len);
    let pr = Program::parse(bytes).ok();
    let need = pr.as_ref().map_or(n, |pr| arena_need(pr).min(n));
    if pr.is_some() {
        match src {
            Some(s) => gm::bake(p, need, s),
            None => gm::keep(p, need),
        }
    }
    let l = (*p).link.len.min(n - need);
    let free = n - need - l;
    let words = pr.as_ref().map_or(0, |pr| pr.led_cache_fit(FX_MEMO_LEDS, free));
    let m = ledmapper_fx_vm::led_cache_bytes(words, FX_MEMO_LEDS).min(free);
    let arena = &mut *addr_of_mut!(FX_ARENA);
    if let Some(vm) = (*p).vm.as_mut() {
        // Disjoint sub-slices: the VM never sees the link region or the cache as buffer
        // memory.
        let (front, tail) = arena[o..o + n].split_at_mut(n - m);
        let bufs = if l > 0 { &mut front[..need] } else { front };
        vm.set_arena(bufs);
        vm.set_led_cache(tail, words, FX_MEMO_LEDS);
    }
}

/// Re-bind every loaded deck's memo cache for `leds` LEDs (empties them). Cold:
/// runs once per map/topology/LED-count change, off the per-LED path.
#[cold]
#[inline(never)]
unsafe fn fx_memo_rebind(leds: usize) {
    FX_MEMO_LEDS = leds.min(FX_TOPO_CAP);
    FX_MEMO_DIRTY = false;
    for d in 0..N_DECKS {
        if let Some(p) = deck(d) {
            if (*p).loaded() {
                bind_arena(p);
            }
        }
    }
}

/// Memo words bound on deck `d` (0 = uncached) — diagnostics / tests.
///
/// # Safety
/// Single firmware thread; the player must be initialized.
#[no_mangle]
pub unsafe extern "C" fn lm_fx_led_cache_words(d: u32) -> u32 {
    deck(deck_index(d))
        .and_then(|p| (*p).vm.as_ref())
        .map_or(0, |vm| vm.led_cache_words_bound() as u32)
}

/// Load (parse + hold) a `.fxb` onto deck `d`, copying it into the deck's
/// static buffer with a fresh VM. The deck is HELD, not activated. Deck A takes
/// FX_ARENA from the front (everything deck B doesn't reserve); deck B reserves
/// exactly its own need from the back, refused when the two don't fit together.
unsafe fn fx_load(d: usize, src: &[u8]) -> Result<(), FxLoadError> {
    // A kiosk visitor's own effect (kiosk_ffi: unloaded on the return to the show).
    let scratch = kiosk_ffi::take_loading_scratch();
    if src.is_empty() || src.len() > FX_MAX_BYTES {
        return Err(FxLoadError::TooLarge);
    }
    // Validate before committing: reject a malformed .fxb so a bad upload can't
    // wedge the render loop on garbage.
    let Ok(prog) = Program::parse(src) else {
        return Err(FxLoadError::Bad);
    };
    // A sensor driver (FUG-107) is not an effect: its "shade" slot is poll().
    if prog.flags & ledmapper_fx_vm::FLAG_DRIVER != 0 {
        return Err(FxLoadError::Bad);
    }
    if d == DECK_A_IDX {
        // Video queued for the previous effect's texture is stale now.
        tex_queue_reset();
    }
    let need = arena_need(&prog);
    let b_reserve = match deck(DECK_B_IDX) {
        Some(b) if (*b).loaded() => (*b).arena_len,
        _ => 0,
    };
    let (off, alen) = if d == DECK_A_IDX {
        if b_reserve > 0 && need > FX_ARENA_BYTES - b_reserve {
            return Err(FxLoadError::ArenaFull);
        }
        (0, FX_ARENA_BYTES - b_reserve)
    } else {
        let a_need = if (*addr_of!(DECK_A)).loaded() {
            Program::parse(&(*addr_of!(DECK_A.bytes))[..DECK_A.len]).map(|p| arena_need(&p)).unwrap_or(0)
        } else {
            0
        };
        if a_need + need > FX_ARENA_BYTES {
            return Err(FxLoadError::ArenaFull);
        }
        // LED groups: room for every lane of its imports (worst case), when it fits
        // beside deck A's buffers; else it reserves without it and its slots fall back
        // (live / default, reported PARTIAL; docs/design/led-groups.md §3.7).
        let lanes = (ledmapper_fx_vm::link_bytes_all_lanes(&prog, None, gm::link_leds()) + 3) & !3;
        let need = if a_need + need + lanes <= FX_ARENA_BYTES { need + lanes } else { need };
        // Deck B also takes up to half the spare arena for its per-LED memo
        // cache (deck A keeps the rest of the spare for its own).
        let spare = FX_ARENA_BYTES - a_need - need;
        let words = prog.led_cache_fit(FX_MEMO_LEDS, spare / 2);
        let cache = (ledmapper_fx_vm::led_cache_bytes(words, FX_MEMO_LEDS) + 3) & !3;
        (FX_ARENA_BYTES - need - cache, need + cache)
    };
    // The source may live in the aux region (a staged upload or read-back): deck B is never
    // claimed under it (callers cut onto deck A first: deck_or_cut).
    let p = if d == DECK_A_IDX {
        addr_of_mut!(DECK_A)
    } else {
        match deck_b_claim() {
            Some(p) => p,
            None => return Err(FxLoadError::ArenaFull),
        }
    };
    if d == OSC_TABLE_DECK {
        // OSC drives this deck: build the name->slot table for the fresh effect
        // (once, off the render path); datagrams waiting for the old effect go
        // too. (A load onto the other deck — a crossfade cue — leaves both
        // alone; the table follows when that deck becomes visible.)
        *addr_of_mut!(OSC_TABLE) = osc::parse_manifest(prog.manifest);
        OSC_TABLE_STALE = false;
        if let Some(mb) = osc_mailbox() {
            mb.clear();
        }
    }
    // Live moves queued for the old effect: its slot numbers mean nothing now.
    (*addr_of_mut!(LIVE_MAILBOX)).clear();
    // Only build the per-LED fixed context mirrors / uv projection / room read
    // on the hot path when the program actually reads them (FUG-122).
    (*p).uses_ctxfix = prog.uses_ctxfix();
    (*p).uses_uv = prog.uses_uv();
    (*p).uses_room = prog.uses_room();
    (*p).state_hash = prog.layout_hash();
    (*p).catchup_dt = 0.0;
    (*p).morph.reset(prog.manifest);
    // Bind uniforms named like a pool entry (imu_quat, ...) to the live pool.
    uniform_pool::bind(d, prog.manifest);
    (*p).shade_led.clear();
    #[cfg(any(lm_cpu_400m, not(target_arch = "riscv32")))]
    fx_lanes::reset(d);
    #[cfg(any(lm_cpu_400m, not(target_arch = "riscv32")))]
    fx_smp::reset(d);
    (*addr_of_mut!(FX_SHADE_FRAME)).clear();
    (*p).prog = None;
    (*p).bytes[..src.len()].copy_from_slice(src);
    (*p).len = src.len();
    // In place: a by-value FxVm::new() goes through a ~5 KB loopTask stack temporary.
    (*p).vm.set_in_place(|vm| FxVm::init_in_place(vm));
    // Start every uniform at its manifest default (fx-perf-study R7). Clients
    // that send set_uniforms after a deploy still override it; before this, an
    // effect nobody configured ran with every uniform at 0 (fx_bench's
    // lavalamp never entered its wave loop).
    if let Some(vm) = (*p).vm.as_mut() {
        kp::for_each_uniform(prog.manifest, |u| {
            if u.n_default > 0 {
                vm.set_uniform(u.slot as usize, &u.default[..u.n_default as usize]);
            }
        });
    }
    // Bind + zero this deck's arena slice (buffers start clean each load; the
    // static memory's pointer is stable so one bind holds).
    (*p).arena_off = off;
    (*p).arena_len = alen;
    (&mut (*addr_of_mut!(FX_ARENA)))[off..off + alen].fill(0);
    // LED groups: a core with imports links here, from the stored module for its import
    // hash (none: every slot at its default, NO_MODULE), before its first frame.
    (*p).link = gm::DeckLink::EMPTY;
    bind_arena_src(p, Some(gm::Src::Fetch));
    // D-500: state initial values + init() run here, at load (fresh state, uniforms
    // at their defaults), not lazily in the first update(): anything that writes the
    // state after the load (a mesh catch-up's `shared state` restore) then wins, and
    // the first frame's guard skips init. Before the JIT patch, on the parsed bytes.
    if let Some(vm) = (*p).vm.as_mut() {
        let f = FxFrame {
            time: FX_F_TIME,
            dt: 0.0,
            frame: FX_F_FRAME,
            led_count: FX_F_LEDS,
            time_fix: FX_F_TIME_FIX,
            ticks: FX_F_TICKS,
            ..Default::default()
        };
        FX_DEADLINE.store(false, core::sync::atomic::Ordering::Relaxed);
        vm.run_init(&prog, &f, &fx_budget());
    }
    if d == DECK_A_IDX {
        // FUG-125: build the on-device JIT (patches JitCall into the resident
        // bytes + installs the segment table). Re-parse from the resident copy so
        // the patched offsets + JIT code slice point at it.
        if let Some(vm) = (*addr_of_mut!(DECK_A.vm)).as_mut() {
            if let Ok(resident) = Program::parse(&(*addr_of!(DECK_A.bytes))[..DECK_A.len]) {
                fx_build_jit(&resident, vm);
            }
        }
        // A fresh effect (re)stamps the perf identity and resets the ring/window
        // so metrics can't be mis-attributed across a hot-reload.
        DECK_A.hash = fxb_hash(src);
        perf_reset_ring();
    } else {
        // Deck B reserved the back of the arena: deck A keeps the front (its own
        // buffers sit there already, so the rebind moves nothing).
        DECK_A.arena_off = 0;
        DECK_A.arena_len = FX_ARENA_BYTES - alen;
        bind_arena(addr_of_mut!(DECK_A));
    }
    // Hand the fresh VM the current topology graph now (if it's resolved; else
    // the next update resolves it and pushes to every deck). Re-resolving the
    // per-LED cache on every load would read its already-resolved indices back
    // as raw segment ids.
    if FX_TOPO_READY {
        if let Some(vm) = (*p).vm.as_mut() {
            fx_push_graph(vm);
        }
    }
    // Parse the resident copy once, after the JIT patch (the bytes don't change
    // again until the next load or clear).
    (*p).prog = Program::parse(core::slice::from_raw_parts((*p).bytes.as_ptr(), (*p).len)).ok();
    FX_ROOM_READY = false;
    FX_DEADLINE.store(false, core::sync::atomic::Ordering::Relaxed);
    fps_invalidate();
    kiosk_ffi::note_load(d, scratch);
    Ok(())
}

/// Load (parse + hold) a `.fxb` onto deck A (see [`fx_load`]). False if the
/// bytes don't fit or don't parse as a valid `.fxb`.
///
/// # Safety
/// `fxb` must point to `len` readable bytes.
#[no_mangle]
pub unsafe extern "C" fn lm_fx_load(fxb: *const u8, len: usize) -> bool {
    if fxb.is_null() || len == 0 {
        return false;
    }
    fx_load(DECK_A_IDX, core::slice::from_raw_parts(fxb, len)).is_ok()
}

/// Clear deck `d` (no program, not active). Clearing deck B hands the aux region
/// back (a video stream can claim it) and deck A the whole arena.
unsafe fn fx_clear(d: usize) {
    fps_invalidate();
    kiosk_ffi::note_load(d, false);
    if d == OSC_TABLE_DECK {
        // OSC loses its deck: drop the table and waiting datagrams; the
        // next OSC rebinds to whichever deck is visible then.
        *addr_of_mut!(OSC_TABLE) = PortTable::empty();
        OSC_TABLE_STALE = true;
        if let Some(mb) = osc_mailbox() {
            mb.clear();
        }
    }
    if d == DECK_A_IDX {
        DECK_A.prog = None;
        DECK_A.len = 0;
        DECK_A.active = false;
        DECK_A.link = gm::DeckLink::EMPTY;
        (*addr_of_mut!(DECK_A.vm)).clear();
        DECK_A.hash = 0;
        DECK_A.id_len = 0;
        (*addr_of_mut!(DECK_A)).morph.clear();
        (*addr_of_mut!(LIVE_MAILBOX)).clear();
        // Drop the JIT table (the exec region is a fixed static, reused on next
        // load; the VM was just cleared above, so the installed table goes too).
        FX_JIT_N = 0;
        perf_reset_ring();
    } else if let Some(p) = deck(DECK_B_IDX) {
        (*p).vm.clear();
        (*p).prog = None;
        (*p).len = 0;
        (*p).link = gm::DeckLink::EMPTY;
        aux_release(AuxOwner::DeckB);
        DECK_A.arena_off = 0;
        DECK_A.arena_len = FX_ARENA_BYTES;
        bind_arena(addr_of_mut!(DECK_A));
    }
}

/// Clear deck A's effect (back to idle).
///
/// # Safety
/// The global player must have been initialized by [`lm_player_init`] and
/// this must not be called reentrantly (single firmware thread).
#[no_mangle]
pub unsafe extern "C" fn lm_fx_clear() {
    fx_clear(DECK_A_IDX);
}

/// Enable/disable the on-device JIT (FUG-125). Takes effect on the NEXT
/// `lm_fx_load`; the caller reloads the effect to rebuild (or tear down) the
/// segments — the HITL A/B flips this and re-submits to measure JIT on vs off.
///
/// # Safety
/// The global player must have been initialized by [`lm_player_init`] and
/// this must not be called reentrantly (single firmware thread).
#[no_mangle]
pub unsafe extern "C" fn lm_fx_set_jit_enabled(enabled: bool) {
    FX_JIT_ENABLED = enabled;
}

/// How many JIT segments the current effect installed (0 = pure interpretation).
///
/// # Safety
/// The global player must have been initialized by [`lm_player_init`] and
/// this must not be called reentrantly (single firmware thread).
#[no_mangle]
pub unsafe extern "C" fn lm_fx_jit_count() -> u32 {
    FX_JIT_N as u32
}

/// JIT bring-up diagnostics (FUG-125): `*plans` = blocks the planner found,
/// `*words` = total RV32 words, `*alloc_ok` = 1 if the exec alloc succeeded.
/// Lets a bench attribute a segments=0 outcome (no hot blocks vs no exec IRAM).
///
/// # Safety
/// The pointer arguments must be null or point to writable/readable memory
/// of the documented size, and the global player must have been initialized
/// by [`lm_player_init`] and not be called reentrantly.
#[no_mangle]
pub unsafe extern "C" fn lm_fx_jit_diag(plans: *mut u32, words: *mut u32, alloc_ok: *mut u32) {
    if !plans.is_null() {
        *plans = FX_JIT_DIAG_PLANS;
    }
    if !words.is_null() {
        *words = FX_JIT_DIAG_WORDS;
    }
    if !alloc_ok.is_null() {
        *alloc_ok = FX_JIT_DIAG_ALLOC_OK;
    }
}

/// Whether deck `d` is loaded AND active.
unsafe fn deck_renders(d: usize) -> bool {
    deck(d).is_some_and(|p| (*p).renders())
}

/// Whether ANY deck is loaded, ACTIVE and renderable — the render loop gates on
/// this (below an active capture / counting probe).
///
/// # Safety
/// The global player must have been initialized by [`lm_player_init`] and
/// this must not be called reentrantly (single firmware thread).
#[no_mangle]
pub unsafe extern "C" fn lm_fx_active() -> bool {
    (0..N_DECKS).any(|d| deck_renders(d))
}

/// Whether deck A has an effect loaded at all (active or parked). Used by
/// persistence (deck A is the persisted deck).
///
/// # Safety
/// The global player must have been initialized by [`lm_player_init`] and
/// this must not be called reentrantly (single firmware thread).
#[no_mangle]
pub unsafe extern "C" fn lm_fx_loaded() -> bool {
    (*addr_of!(DECK_A)).loaded()
}

/// Mark deck `d`'s loaded effect active (true) or parked (false). No-op with
/// nothing loaded.
unsafe fn fx_set_active(d: usize, active: bool) {
    if let Some(p) = deck(d) {
        if (*p).loaded() {
            if (*p).active != active {
                fps_invalidate();
            }
            (*p).active = active;
            if active {
                // The deck just started: the incoming side of a crossfade (cue),
                // until the position moves (note_live_control).
                OSC_XF_TOWARD = d;
            }
        }
    }
}

/// Mark deck A's loaded effect active (true) or parked (false).
///
/// # Safety
/// The global player must have been initialized by [`lm_player_init`] and
/// this must not be called reentrantly (single firmware thread).
#[no_mangle]
pub unsafe extern "C" fn lm_fx_set_active(active: bool) {
    fx_set_active(DECK_A_IDX, active);
}

/// Set the max instruction count for one update()/shade() invocation (bounded
/// execution, primary guard). 0 restores the default.
///
/// # Safety
/// The global player must have been initialized by [`lm_player_init`] and
/// this must not be called reentrantly (single firmware thread).
#[no_mangle]
pub unsafe extern "C" fn lm_fx_set_budget(instructions: u32) {
    FX_BUDGET = if instructions == 0 {
        ledmapper_fx_vm::DEFAULT_BUDGET
    } else {
        instructions
    };
}

/// Raise/lower the wall-time deadline flag (secondary guard). The C++ hardware
/// timer callback calls this with `true` at the frame deadline; the render loop
/// clears it (false) before each frame's update()/shade() sweep. Cheap atomic
/// store — safe to call from an ISR/timer context. TODO(hw): wire an
/// esp_timer/systimer one-shot armed each frame to invoke this at the deadline.
#[no_mangle]
pub extern "C" fn lm_fx_set_deadline(hit: bool) {
    FX_DEADLINE.store(hit, core::sync::atomic::Ordering::Relaxed);
}

/// Last update() bounded-exec outcome: 0=Ok, 1=budget exceeded, 2=wall-time
/// timeout, 3=fault (a malformed program stopped instead of panicking). For
/// the rate-limited `[fx]` diagnostic log in the render loop.
///
/// # Safety
/// The global player must have been initialized by [`lm_player_init`] and
/// this must not be called reentrantly (single firmware thread).
#[no_mangle]
pub unsafe extern "C" fn lm_fx_last_update_outcome() -> u32 {
    FX_LAST_UPDATE_OUTCOME
}

/// Apply a uniform value to deck `d`'s VM.
unsafe fn fx_set_uniform(d: usize, slot: u32, vals: &[f32]) {
    if let Some(p) = deck(d) {
        if let Some(vm) = (*p).vm.as_mut() {
            vm.set_uniform(slot as usize, vals);
        }
    }
}

/// Apply a uniform value (`vals` = its slot count, 1..16) to deck A's VM.
///
/// # Safety
/// `vals` must point to `n` readable f32.
#[no_mangle]
pub unsafe extern "C" fn lm_fx_set_uniform(slot: u32, vals: *const f32, n: usize) {
    if vals.is_null() || n == 0 {
        return;
    }
    fx_set_uniform(DECK_A_IDX, slot, core::slice::from_raw_parts(vals, n));
}

/// Select OSC addressing mode: `true` (default) resolves uniform names via the
/// active effect's manifest (falling back to slot index for unknown names);
/// `false` treats every address as a raw slot number. Exposed so the app / a
/// bench can A-B the name-lookup cost and so slot-only can be forced.
///
/// # Safety
/// The global player must have been initialized by [`lm_player_init`] and
/// this must not be called reentrantly (single firmware thread).
#[no_mangle]
pub unsafe extern "C" fn lm_osc_set_by_name(by_name: bool) {
    OSC_BY_NAME = by_name;
}

/// Ingest one OSC datagram and drive the visible deck's uniforms from it (see
/// `osc_targets`).
/// Returns the number of uniform writes applied (0 if no effect is active, the
/// datagram isn't valid OSC, or nothing matched). Meant to be called from the
/// UDP receive task — it never blocks and never allocates.
///
/// # Safety
/// `data` must point to `len` readable bytes.
#[no_mangle]
pub unsafe extern "C" fn lm_osc_ingest(data: *const u8, len: usize) -> u32 {
    if data.is_null() || len == 0 || !lm_fx_active() {
        return 0;
    }
    let bytes = core::slice::from_raw_parts(data, len);
    let mask = osc_targets();
    let cfg = OscConfig { prefix: "/", by_name: OSC_BY_NAME };
    let table = &*addr_of!(OSC_TABLE);
    // OSC is a live show: the schedule holds off (D-567).
    sched_ffi::note_live();
    osc::ingest(bytes, &cfg, table, &mut |slot, vals| osc_write(mask, slot, vals)) as u32
}

/// Heap bytes [`lm_osc_mailbox_bind`] needs (4-byte aligned).
#[no_mangle]
pub extern "C" fn lm_osc_mailbox_bytes() -> usize {
    core::mem::size_of::<OscMailbox>()
}

/// Whether [`lm_osc_mailbox_bind`] has run.
#[no_mangle]
pub unsafe extern "C" fn lm_osc_mailbox_bound() -> bool {
    !(*addr_of!(OSC_MAILBOX)).is_null()
}

/// Bind the OSC mailbox to `mem` (at least [`lm_osc_mailbox_bytes`], 4-aligned,
/// living for the process), emptied. Once only: a second bind is refused.
/// Returns whether `mem` is now the mailbox.
///
/// # Safety
/// `mem` must be valid for that many writes and never used elsewhere; serialized
/// with [`lm_osc_post`] / [`lm_osc_drain`] (the same critical section).
#[no_mangle]
pub unsafe extern "C" fn lm_osc_mailbox_bind(mem: *mut u8) -> bool {
    if mem.is_null()
        || (mem as usize) % core::mem::align_of::<OscMailbox>() != 0
        || !(*addr_of!(OSC_MAILBOX)).is_null()
    {
        return false;
    }
    let mb = mem as *mut OscMailbox;
    mb.write(OscMailbox::new());
    *addr_of_mut!(OSC_MAILBOX) = mb;
    true
}

/// Stash one OSC datagram for the next frame (netstack build: the UDP receive
/// path calls this from the network task). Latest value per address wins — a
/// controller faster than the render rate never queues. Returns the messages
/// kept (0 before [`lm_osc_mailbox_bind`]). Never blocks, never allocates.
///
/// # Safety
/// `data` must point to `len` readable bytes; the caller serializes this with
/// [`lm_osc_drain`] (a short critical section).
#[no_mangle]
pub unsafe extern "C" fn lm_osc_post(data: *const u8, len: usize) -> u32 {
    if data.is_null() || len == 0 {
        return 0;
    }
    match osc_mailbox() {
        Some(mb) => {
            let kept = mb.post(core::slice::from_raw_parts(data, len)) as u32;
            OSC_RX = OSC_RX.wrapping_add(1);
            OSC_POSTED = OSC_POSTED.wrapping_add(kept);
            kept
        }
        None => 0,
    }
}

/// The OSC mailbox's counters since boot, for the console: `out` gets rx (datagrams
/// posted), posted (messages kept), coalesced, dropped (`osc::Mailbox`), drains
/// (frames that applied something), fill_max (most entries waiting at one drain),
/// capacity (entries). Returns false (all zero) before the mailbox is bound.
///
/// # Safety
/// `out` must be valid for 7 writes; serialized with [`lm_osc_post`] / [`lm_osc_drain`].
#[no_mangle]
pub unsafe extern "C" fn lm_osc_stats(out: *mut u32) -> bool {
    let o = core::slice::from_raw_parts_mut(out, 7);
    o.fill(0);
    let Some(mb) = osc_mailbox() else { return false };
    o.copy_from_slice(&[
        OSC_RX,
        OSC_POSTED,
        mb.coalesced,
        mb.dropped,
        OSC_DRAINS,
        OSC_FILL_MAX,
        OscMailbox::CAPACITY as u32,
    ]);
    true
}

/// Apply the OSC waiting in the mailbox to the visible deck's uniforms (at a frame
/// boundary, before update()). Returns the uniform writes.
///
/// # Safety
/// Render task, under the player lock; serialized with [`lm_osc_post`].
#[no_mangle]
pub unsafe extern "C" fn lm_osc_drain() -> u32 {
    let Some(mb) = osc_mailbox() else { return 0 };
    let fill = mb.len() as u32;
    if fill == 0 {
        return 0;
    }
    OSC_DRAINS = OSC_DRAINS.wrapping_add(1);
    OSC_FILL_MAX = OSC_FILL_MAX.max(fill);
    if !lm_fx_active() {
        mb.clear();
        return 0;
    }
    let mask = osc_targets();
    let cfg = OscConfig { prefix: "/", by_name: OSC_BY_NAME };
    let table = &*addr_of!(OSC_TABLE);
    mb.drain(&cfg, table, &mut |slot, vals| osc_write(mask, slot, vals)) as u32
}

/// The global crossfade (Player::set_crossfade), latched once per frame by
/// lm_fx_update so the per-LED blend reads two plain statics.
static mut FX_XF_POS: f32 = 0.0;
static mut FX_XF_MODE: u32 = 0;
/// SetCrossfade.ppa_blend (EXPERIMENTAL, P4 only): blend a linear-RGB crossfade
/// on the PPA. Sticky until the next set_crossfade.
static mut FX_XF_PPA: bool = false;

/// Run `update()` once for this frame (before the per-LED shade sweep) on EVERY
/// active deck, first advancing any keypoint morph on that deck. Clears the
/// wall-time deadline flag first (a fresh frame gets the full budget) and
/// latches the frame context + crossfade the shade sweep reuses. Returns false
/// when no deck has an effect loaded. A cancelled update (budget/timeout) still
/// counts — a partial state advance is harmless.
///
/// # Safety
/// The global player must have been initialized by [`lm_player_init`] and
/// this must not be called reentrantly (single firmware thread).
#[no_mangle]
pub unsafe extern "C" fn lm_fx_update(time_s: f32, dt_s: f32, frame: u32, led_count: u32) -> bool {
    FX_DEADLINE.store(false, core::sync::atomic::Ordering::Relaxed);
    let b_loaded = FX_AUX_OWNER == AuxOwner::DeckB;
    if !(*addr_of!(DECK_A)).loaded() && !b_loaded {
        XF_FRAME_DECKS = 0;
        return false;
    }
    if b_loaded {
        fx_latch_crossfade();
    }
    XF_FRAME_DECKS = fx_frame_decks(b_loaded);
    // The room frame follows the map and the pose: rebuild when either changed
    // (only for effects that read it — the rest never pay the sweep).
    let uses_room = DECK_A.uses_room || (b_loaded && deck(DECK_B_IDX).is_some_and(|p| (*p).uses_room));
    if uses_room && (!FX_ROOM_READY || FX_ROOM_GEN != player().fixture_pose_gen()) {
        fx_rebuild_room();
    }
    #[allow(unused_mut)]
    let mut f = FxFrame {
        time: time_s,
        dt: dt_s,
        frame,
        led_count,
        // Q16.16 mirrors for LoadCtxFix (computed once per frame, not per LED).
        time_fix: q16_16(time_s),
        dt_fix: q16_16(dt_s),
        // D-684: the effect clock's tick count (lm_fx_clock).
        ticks: FX_CLOCK_TICKS,
        room_posed: FX_ROOM_POSED,
        room_min: FX_ROOM_MIN,
        room_max: FX_ROOM_MAX,
        room_min_fix: FX_ROOM_MIN_FIX,
        room_max_fix: FX_ROOM_MAX_FIX,
        ..Default::default()
    };
    // imu.accel (g) / imu.gyro (rad/s) + Q16.16 mirrors, only while a sensor
    // runs: one inline flag load otherwise (the sensor code stays out of the
    // per-frame cache footprint — fx_bench sweep16 is sensitive to it).
    if sensor_ffi::SENSOR_LIVE.load(core::sync::atomic::Ordering::Relaxed) {
        sensor_ffi::fill_frame_imu(&mut f);
    }
    // Capture the frame context so the per-LED shade() sweep sees the same
    // time/dt/frame (shaders animate off `time` in shade()).
    FX_F_TIME = time_s;
    FX_F_DT = dt_s;
    FX_F_FRAME = frame;
    FX_F_LEDS = led_count;
    // Convert the frame's fixed mirrors ONCE here (not per LED) so lm_fx_shade
    // just copies the ints — a fixed-only shader pays no per-LED soft-float, and
    // an all-float shader pays nothing at all (FUG-122).
    FX_F_TIME_FIX = q16_16(time_s);
    FX_F_DT_FIX = q16_16(dt_s);
    FX_F_TICKS = FX_CLOCK_TICKS;
    (*addr_of_mut!(FX_SHADE_FRAME)).set(f);
    // Refresh the per-LED topology cache if a map/topology upload invalidated it,
    // so the coming shade() sweep sees current led.seg / led.s / led.branch.
    if !FX_TOPO_READY {
        fx_rebuild_topo();
        fx_push_graph_all();
    }
    // Per-LED memo caches follow the map: a map/topology upload (dirty) or a new
    // LED count re-binds them (empty) before this frame's shade sweep refills.
    if FX_MEMO_DIRTY || FX_MEMO_LEDS != (led_count as usize).min(FX_TOPO_CAP) {
        fx_memo_rebind(led_count as usize);
    }
    // A new frame: reset the per-frame Tier-1 accumulators (they sum over both
    // decks' update + the coming per-LED sweep).
    FX_INSTR_UPDATE = 0;
    FX_INSTR_SHADE = 0;
    FX_STACK_MAX = 0;
    // Live pool values (sensor fusion, driver exports) into their bound uniforms
    // before update(), so update() and every shade() see the same sample.
    if uniform_pool::ANY_BOUND {
        uniform_pool::apply_frame();
    }
    if let Some(oc) = fx_update_deck(addr_of_mut!(DECK_A), &f, dt_s) {
        FX_LAST_UPDATE_OUTCOME = oc as u32;
    }
    if b_loaded {
        if let Some(p) = deck(DECK_B_IDX) {
            fx_update_deck(p, &f, dt_s);
        }
    }
    true
}

/// Latch the crossfade for this frame's blend (only read with deck B loaded).
#[cold]
#[inline(never)]
unsafe fn fx_latch_crossfade() {
    let pl = player();
    // A power transition playing its effect drives the mix (power_ffi.rs).
    FX_XF_POS = match power_ffi::xf_override() {
        Some(x) => x,
        None => pl.crossfade(),
    };
    FX_XF_MODE = pl.crossfade_mode();
}

/// Run one deck's update() for this frame (advancing its keypoint morph first);
/// None when the deck doesn't render.
#[inline(always)]
unsafe fn fx_update_deck(p: *mut DeckState, f: &FxFrame, dt_s: f32) -> Option<Outcome> {
    if !(*p).renders() {
        return None;
    }
    let prog = (*p).prog.as_ref()?;
    let vm = (*p).vm.as_mut()?;
    // A keypoint morph moves the uniforms first, so this frame's update and
    // shade see the same in-between position (out of line: rarely running).
    if (*p).morph.running() {
        fx_advance_morph(p, dt_s);
    }
    if (*p).catchup_dt != 0.0 {
        return Some(fx_update_catchup(p, f));
    }
    Some(if PERF_MODE == PERF_FULL {
        // FULL: pay the counted VM path so instr_update / stack_max are real.
        let (oc, c) = vm.run_update_counted(prog, f, &fx_budget());
        FX_INSTR_UPDATE = FX_INSTR_UPDATE.saturating_add(c.instrs);
        FX_STACK_MAX = FX_STACK_MAX.max(c.stack_max);
        oc
    } else {
        // BASIC/OFF: the plain path — no per-opcode counting overhead.
        vm.run_update_bounded(prog, f, &fx_budget())
    })
}

/// The first update() after a restored `shared state` snapshot: this frame's `dt` plus
/// the time since the snapshot, once (an integrator lands where the gateway's is).
#[cold]
#[inline(never)]
unsafe fn fx_update_catchup(p: *mut DeckState, f: &FxFrame) -> Outcome {
    let mut g = *f;
    g.dt += (*p).catchup_dt;
    g.dt_fix = q16_16(g.dt);
    (*p).catchup_dt = 0.0;
    let (Some(prog), Some(vm)) = ((*p).prog.as_ref(), (*p).vm.as_mut()) else { return Outcome::Ok };
    vm.run_update_bounded(prog, &g, &fx_budget())
}

#[cold]
#[inline(never)]
unsafe fn fx_advance_morph(p: *mut DeckState, dt_s: f32) {
    if let (Some(v), Some(vm)) = ((*p).morph.advance(dt_s), (*p).vm.as_mut()) {
        (*p).morph.rules.unpack(&v, |slot, vals| vm.set_uniform(slot as usize, vals));
    }
}

/// Which optional per-LED inputs the deck's program reads (DeckState::uses_*).
#[derive(Clone, Copy)]
struct FxUses {
    uv: bool,
    room: bool,
    ctxfix: bool,
}

#[inline(always)]
unsafe fn fx_uses(p: *const DeckState) -> FxUses {
    FxUses { uv: (*p).uses_uv, room: (*p).uses_room, ctxfix: (*p).uses_ctxfix }
}

/// Build LED `idx`'s shade() input in `led` (one of the deck's reused scratch
/// LEDs) exactly as the scalar path always has: the scalar shade and the P4's
/// lane batches (fx_shade_batch) share it, so both see identical inputs.
#[inline(always)]
unsafe fn fx_frame_led(u: FxUses, led: &mut FxLed, idx: u32, x: f32, y: f32, z: f32) {
    // Per-LED topology (led.seg / led.s / led.branch) from the cache the last
    // lm_fx_update refreshed. `idx` is the map index — exactly this cache's key.
    // No association (or no topology stored) → seg = -1, s = 0, branch = false.
    let t = topo_store().get(idx as usize).copied().unwrap_or(FxLedTopo::NONE);
    // The uv projection is per-LED soft-float; skip it entirely unless the effect
    // reads led.uv (FUG-122).
    let uv = if u.uv {
        [
            ((x - FX_UV_MIN[0]) * FX_UV_INV[0]).clamp(0.0, 1.0),
            ((y - FX_UV_MIN[1]) * FX_UV_INV[1]).clamp(0.0, 1.0),
        ]
    } else {
        [0.0, 0.0]
    };
    // Overwrite the deck's reused scratch field by field — no per-LED struct
    // re-zero.
    led.pos = [x, y, z];
    led.idx = idx;
    if t.seg < 0 {
        // No association (or no topology stored): skip the decode.
        led.seg = -1;
        led.s = 0.0;
        led.branch = false;
        led.dist = 0.0;
    } else {
        led.seg = (t.seg & !TOPO_BRANCH) as i32;
        led.s = t.s.get();
        led.branch = t.seg & TOPO_BRANCH != 0;
        led.dist = t.dist.get();
    }
    led.uv = uv;
    if u.room && FX_ROOM_POSED {
        let o = room_of([x, y, z]);
        led.room = o;
        led.room_fix = [q16_16(o[0]), q16_16(o[1]), q16_16(o[2])];
    }
    // Fixed (Q16.16) mirrors read by LoadCtxFix — built ONLY when the effect
    // actually reads them (FUG-122), so an all-float shader pays zero per-LED
    // overhead and the resident cache never grows.
    if u.ctxfix {
        led.pos_fix = [q16_16(x), q16_16(y), q16_16(z)];
        led.uv_fix = [q16_16(uv[0]), q16_16(uv[1])];
        led.s_fix = q16_16(led.s);
        led.dist_fix = q16_16(led.dist);
    }
}

/// Shade one LED on deck `p`: run `shade(led)` → rgb. None when the deck has no
/// program OR the invocation was cancelled by a bounded-execution guard.
// Inlined into both lm_fx_shade paths: the single-deck one must stay exactly the
// one-function hot path it was (fx_bench measures it; an extra call frame and a
// second hot code block per LED cost several percent through the flash cache).
#[inline(always)]
unsafe fn fx_shade_one(p: *mut DeckState, idx: u32, x: f32, y: f32, z: f32) -> Option<Rgb8> {
    // &mut: run_shade writes the VM's resident scratch (stack/locals) in place
    // instead of allocating per LED (FUG-122 framing hill-climb).
    let vm = (*p).vm.as_mut()?;
    // Parsed once at load (DeckState::prog), not per LED.
    let prog = (*p).prog.as_ref()?;
    // Borrow the frame context lm_fx_update built for this frame (shared by both
    // decks), so `time`/`dt`/`frame` are the same as update() and nothing
    // frame-wide is rebuilt per LED. Before the first update() of a fresh
    // effect, a zero Frame (the render loop always updates first).
    let f: &FxFrame = (*addr_of_mut!(FX_SHADE_FRAME)).get_or_insert_with(FxFrame::default);
    // Per deck: each deck's program reads (and so refreshes) a different set of
    // the optional mirrors, so a shared scratch would leak one deck's room /
    // fixed values into the other.
    let u = fx_uses(p);
    let led: &mut FxLed = (*p).shade_led.get_or_insert_with(FxLed::default);
    fx_frame_led(u, led, idx, x, y, z);
    let (c, outcome) = if PERF_MODE == PERF_FULL {
        // FULL: count this LED's opcodes into the per-frame shade accumulator
        // and lift the stack high-water. This is the hottest path, so the
        // counting is gated behind FULL exactly as perf-monitoring.md requires.
        let (c, outcome, k): (Rgb8, Outcome, FxCounters) = vm.run_shade_counted(prog, f, led, &fx_budget());
        FX_INSTR_SHADE = FX_INSTR_SHADE.saturating_add(k.instrs);
        if k.stack_max > FX_STACK_MAX {
            FX_STACK_MAX = k.stack_max;
        }
        (c, outcome)
    } else {
        vm.run_shade_bounded(prog, f, led, &fx_budget())
    };
    (outcome == Outcome::Ok).then_some(c)
}

/// Shade one LED: each active deck's `shade(led)`, blended by the crossfade
/// lm_fx_update latched (position 0 = all deck A .. 1 = all deck B; mode 0 =
/// linear RGB, 1 = HSV). At either endpoint only that deck shades, so a parked
/// crossfader costs one deck; a lone active deck shows at full. `x`,`y`,`z` are
/// the LED's position (the render loop passes the stored map position via
/// lm_map_led). Returns false when no deck produced a colour (nothing loaded, or
/// a bounded-execution guard cancelled it) — the caller holds black for that LED
/// rather than hanging the render task.
///
/// # Safety
/// `rgb` must point to 3 writable bytes.
#[no_mangle]
pub unsafe extern "C" fn lm_fx_shade(idx: u32, x: f32, y: f32, z: f32, rgb: *mut u8) -> bool {
    // The common case — deck B not loaded (the aux region is free or holds a
    // video stream): deck A alone, straight through.
    if FX_AUX_OWNER != AuxOwner::DeckB {
        return match fx_shade_one(addr_of_mut!(DECK_A), idx, x, y, z) {
            Some((r, g, b)) => {
                *rgb = r;
                *rgb.add(1) = g;
                *rgb.add(2) = b;
                true
            }
            None => false,
        };
    }
    fx_shade_decks(idx, x, y, z, rgb)
}

/// The two-deck shade + crossfade blend (deck B loaded).
#[cold]
#[inline(never)]
unsafe fn fx_shade_decks(idx: u32, x: f32, y: f32, z: f32, rgb: *mut u8) -> bool {
    let t = FX_XF_POS;
    let a = (*addr_of!(DECK_A)).renders();
    let b = deck_renders(DECK_B_IDX);
    let ca = if a && !(b && t >= 1.0) { fx_shade_one(addr_of_mut!(DECK_A), idx, x, y, z) } else { None };
    let cb = match deck(DECK_B_IDX) {
        Some(p) if b && !(a && t <= 0.0) => fx_shade_one(p, idx, x, y, z),
        _ => None,
    };
    let (r, g, bl) = match (ca, cb) {
        (Some(ca), Some(cb)) => kp::blend_rgb8(ca, cb, t, FX_XF_MODE),
        (Some(c), None) | (None, Some(c)) => c,
        (None, None) => return false,
    };
    *rgb = r;
    *rgb.add(1) = g;
    *rgb.add(2) = bl;
    true
}

// -- the P4's lane executor (docs/design/p4-pie-simd.md) ------------------------
// The ESP32-P4 shades 16 LEDs per pass through fx_vm::lanes: one opcode dispatch
// per instruction per batch instead of per LED, with the boot-verified PIE (SIMD)
// kernels on the integer and move ops. Bit-exact with the scalar VM by
// construction (every float op is the scalar helper, lane by lane), and any batch
// the lanes can't run exactly (a data-dependent branch, a side-effecting op, a
// fault or budget stop) is rerun on the scalar VM. LanePolicy backs a program the
// lanes don't help off to scalar. lm_fx_lanes switches it at run time. Built for
// the P4 and the host (tests/shade_batch.rs); the C6/C3 never call it.
#[cfg(any(lm_cpu_400m, not(target_arch = "riscv32")))]
mod fx_lanes {
    use super::*;
    pub use ledmapper_fx_vm::lanes::L;
    use ledmapper_fx_vm::lanes::{k, LanePolicy, LaneScratch};

    pub static mut ON: bool = true;
    /// PIE kernel mask from the boot self-test (run on the render task, the
    /// only task that uses PIE: FreeRTOS saves its registers lazily per task).
    static mut PIE_READY: bool = false;
    pub static mut SC: LaneScratch = LaneScratch::new();
    /// Per deck: the lane LEDs (like DeckState::shade_led, reset at load), the
    /// policy and the frame it last started.
    // Built in place (all zero: .bss). A `get_or_insert_with(|| [..; L])` built
    // the 1.5 KB array on the stack first, on the render task's deepest path.
    const LED0: FxLed = FxLed {
        pos: [0.0; 3],
        idx: 0,
        seg: 0,
        s: 0.0,
        branch: false,
        dist: 0.0,
        uv: [0.0; 2],
        pos_fix: [0; 3],
        uv_fix: [0; 2],
        s_fix: 0,
        dist_fix: 0,
        room: [0.0; 3],
        room_fix: [0; 3],
    };
    pub static mut LEDS: [[FxLed; L]; 2] = [[LED0; L]; 2];
    static mut POL: [LanePolicy; 2] = [LanePolicy::new(), LanePolicy::new()];
    static mut LAST_FRAME: [u32; 2] = [u32::MAX; 2];
    /// Counters for lm_fx_lanes: batches run in lanes / on scalar.
    pub static mut N_LANES: u32 = 0;
    pub static mut N_SCALAR: u32 = 0;

    /// A new program on deck `d` (fx_load).
    pub unsafe fn reset(d: usize) {
        if d < 2 {
            (*addr_of_mut!(LEDS))[d] = [LED0; L];
            (*addr_of_mut!(POL))[d] = LanePolicy::new();
            LAST_FRAME[d] = u32::MAX;
        }
    }

    pub unsafe fn pie_mask() -> u32 {
        if !PIE_READY {
            PIE_READY = true;
            k::set_pie_mask(k::pie_selftest(64));
        }
        k::pie_mask()
    }

    /// Shade LEDs `idx0 .. idx0 + n` (n <= L) on deck `p` (index `d`) into
    /// `out`: in lanes when the policy says so and the batch runs exactly, else
    /// per LED on the scalar VM (fx_shade_one, unchanged). One LED alone skips the
    /// lanes: they compute all 16 either way. Returns how many LEDs are done (with
    /// `stop`, none after the first one a guard cancelled, long_frame.h) and whether
    /// `stop` found one.
    pub unsafe fn shade_deck(p: *mut DeckState, d: usize, idx0: u32, n: usize, xyz: *const f32, stop: bool, out: &mut [Option<Rgb8>; L]) -> (usize, bool) {
        let f: &FxFrame = (*addr_of_mut!(FX_SHADE_FRAME)).get_or_insert_with(FxFrame::default);
        let pol = &mut (*addr_of_mut!(POL))[d];
        if LAST_FRAME[d] != f.frame {
            LAST_FRAME[d] = f.frame;
            pol.begin_frame(1);
        }
        if ON && PERF_MODE != PERF_FULL && pol.want() && n > 1 {
            let u = fx_uses(p);
            if let (Some(vm), Some(prog)) = ((*p).vm.as_mut(), (*p).prog.as_ref()) {
                let _ = pie_mask();
                let leds = &mut (*addr_of_mut!(LEDS))[d];
                // A short batch pads with its last LED (shaded twice, discarded).
                for (lane, led) in leds.iter_mut().enumerate() {
                    let j = lane.min(n - 1);
                    let q = xyz.add(3 * j);
                    fx_frame_led(u, led, idx0 + j as u32, *q, *q.add(1), *q.add(2));
                }
                let mut rgb: [Rgb8; L] = [(0, 0, 0); L];
                let r = vm.run_shade_lanes(prog, f, leds, &mut *addr_of_mut!(SC), &fx_budget(), &mut rgb);
                pol.record(r);
                if r.is_ok() {
                    N_LANES = N_LANES.wrapping_add(1);
                    for j in 0..n {
                        out[j] = Some(rgb[j]);
                    }
                    return (n, false);
                }
            }
        }
        N_SCALAR = N_SCALAR.wrapping_add(1);
        for j in 0..n {
            let q = xyz.add(3 * j);
            out[j] = fx_shade_one(p, idx0 + j as u32, *q, *q.add(1), *q.add(2));
            if stop && out[j].is_none() {
                return (j + 1, true);
            }
        }
        (n, false)
    }
}

/// The P4's batched lm_fx_shade: LEDs `idx0 .. idx0 + n` (n <= 16, consecutive
/// map indices) at positions `xyz[3 * j ..]`, colours to `rgb[3 * j ..]`.
/// Returns a bitmask of the LEDs that produced a colour (bit j = LED idx0 + j),
/// with the same per-LED meaning as lm_fx_shade's return. Two decks are each
/// shaded in a batch and blended per LED exactly as fx_shade_decks does.
///
/// Bits 16.. = LEDs at the end of the batch that were NOT shaded (0 = all were): the
/// call ends after the first LED a guard cancelled, so it lasts one such LED at most
/// (100,000 steps), not 16 (long_frame.h). The caller comes back for the rest.
/// Bit 31 = there was such an LED on some deck, even if the other deck gave it a colour.
///
/// # Safety
/// `xyz` must point to 3n floats and `rgb` to 3n writable bytes.
#[cfg(any(lm_cpu_400m, not(target_arch = "riscv32")))]
#[no_mangle]
pub unsafe extern "C" fn lm_fx_shade_batch(idx0: u32, n: u32, xyz: *const f32, rgb: *mut u8) -> u32 {
    use fx_lanes::L;
    let all = (n as usize).min(L);
    let mut n = all;
    let (mut cut_a, mut cut_b) = (false, false);
    let mut ca: [Option<Rgb8>; L] = [None; L];
    let mut mask = 0u32;
    if FX_AUX_OWNER != AuxOwner::DeckB {
        (n, cut_a) = fx_lanes::shade_deck(addr_of_mut!(DECK_A), DECK_A_IDX, idx0, n, xyz, true, &mut ca);
        for (j, c) in ca.iter().enumerate().take(n) {
            if let Some((r, g, b)) = *c {
                *rgb.add(3 * j) = r;
                *rgb.add(3 * j + 1) = g;
                *rgb.add(3 * j + 2) = b;
                mask |= 1 << j;
            }
        }
        return mask | (((all - n) as u32) << 16) | (((cut_a | cut_b) as u32) << 31);
    }
    // Two decks: the same choices as fx_shade_decks, per batch.
    let t = FX_XF_POS;
    let a = (*addr_of!(DECK_A)).renders();
    let b = deck_renders(DECK_B_IDX);
    if a && !(b && t >= 1.0) {
        (n, cut_a) = fx_lanes::shade_deck(addr_of_mut!(DECK_A), DECK_A_IDX, idx0, n, xyz, true, &mut ca);
    }
    let mut cb: [Option<Rgb8>; L] = [None; L];
    if let Some(p) = deck(DECK_B_IDX) {
        if b && !(a && t <= 0.0) {
            (n, cut_b) = fx_lanes::shade_deck(p, DECK_B_IDX, idx0, n, xyz, true, &mut cb);
        }
    }
    for j in 0..n {
        let (r, g, bl) = match (ca[j], cb[j]) {
            (Some(x), Some(y)) => kp::blend_rgb8(x, y, t, FX_XF_MODE),
            (Some(c), None) | (None, Some(c)) => c,
            (None, None) => continue,
        };
        *rgb.add(3 * j) = r;
        *rgb.add(3 * j + 1) = g;
        *rgb.add(3 * j + 2) = bl;
        mask |= 1 << j;
    }
    mask | (((all - n) as u32) << 16) | (((cut_a | cut_b) as u32) << 31)
}

/// EXPERIMENTAL (SetCrossfade.ppa_blend): the PPA's foreground alpha for this
/// frame's crossfade (deck B over deck A, 0..255), or -1 when the frame is not a
/// PPA crossfade: the flag is off, the mode is HSV, or not both decks render with
/// the crossfade strictly between them. After lm_fx_update (which latches it).
#[cfg(any(lm_cpu_400m, not(target_arch = "riscv32")))]
#[no_mangle]
pub unsafe extern "C" fn lm_fx_xfade_ppa_alpha() -> i32 {
    let t = FX_XF_POS;
    if !FX_XF_PPA || FX_XF_MODE == kp::COLOR_HSV || FX_AUX_OWNER != AuxOwner::DeckB || !(t > 0.0 && t < 1.0) {
        return -1;
    }
    if !(*addr_of!(DECK_A)).renders() || !deck_renders(DECK_B_IDX) {
        return -1;
    }
    (t * 255.0 + 0.5) as i32
}

/// The PPA crossfade's batch: shade LEDs `idx0 .. idx0 + n` on deck A into
/// `rgb_a` and on deck B into `rgb_b` (3 bytes per LED each), unblended. Returns
/// bit j = deck A produced LED j, bit 16 + j = deck B did.
///
/// # Safety
/// `xyz` must point to 3n floats, `rgb_a` and `rgb_b` to 3n writable bytes each.
#[cfg(any(lm_cpu_400m, not(target_arch = "riscv32")))]
#[no_mangle]
pub unsafe extern "C" fn lm_fx_shade_batch_decks(idx0: u32, n: u32, xyz: *const f32, rgb_a: *mut u8, rgb_b: *mut u8) -> u32 {
    use fx_lanes::L;
    let n = (n as usize).min(L);
    let mut mask = 0u32;
    let mut c: [Option<Rgb8>; L] = [None; L];
    fx_lanes::shade_deck(addr_of_mut!(DECK_A), DECK_A_IDX, idx0, n, xyz, false, &mut c);
    for (j, v) in c.iter().enumerate().take(n) {
        if let Some((r, g, b)) = *v {
            *rgb_a.add(3 * j) = r;
            *rgb_a.add(3 * j + 1) = g;
            *rgb_a.add(3 * j + 2) = b;
            mask |= 1 << j;
        }
    }
    if let Some(p) = deck(DECK_B_IDX) {
        c = [None; L];
        fx_lanes::shade_deck(p, DECK_B_IDX, idx0, n, xyz, false, &mut c);
        for (j, v) in c.iter().enumerate().take(n) {
            if let Some((r, g, b)) = *v {
                *rgb_b.add(3 * j) = r;
                *rgb_b.add(3 * j + 1) = g;
                *rgb_b.add(3 * j + 2) = b;
                mask |= 1 << (16 + j);
            }
        }
    }
    mask
}

/// The CPU crossfade of one LED (`blend_rgb8` at this frame's position and
/// mode): the PPA crossfade's fallback when the PPA can't run.
///
/// # Safety
/// `a`, `b` must point to 3 bytes, `out` to 3 writable bytes.
#[cfg(any(lm_cpu_400m, not(target_arch = "riscv32")))]
#[no_mangle]
pub unsafe extern "C" fn lm_fx_xfade_cpu(a: *const u8, b: *const u8, out: *mut u8) {
    let (r, g, bl) = kp::blend_rgb8((*a, *a.add(1), *a.add(2)), (*b, *b.add(1), *b.add(2)), FX_XF_POS, FX_XF_MODE);
    *out = r;
    *out.add(1) = g;
    *out.add(2) = bl;
}

/// TEST IMAGES ONLY (`LM_FXDG`, the real-render digest check; docs/design/p4-pie-simd.md
/// §3): install a synthetic `n`-LED map, every LED mapped, at positions from integer
/// arithmetic and IEEE basic ops only, so the host replay (`fxdg_replay`) builds the
/// same map bit for bit.
#[cfg(any(lm_cpu_400m, not(target_arch = "riscv32")))]
#[no_mangle]
pub unsafe extern "C" fn lm_fxdg_map(n: u32) -> u32 {
    *addr_of_mut!(MAP_META) = None;
    groups_forget();
    gm::groups_changed();
    reset_topo_cache();
    FX_UV_READY = false;
    FX_ROOM_READY = false;
    pos_store().fill([F24::ZERO; 3]);
    mapped_store().fill(0);
    let n = (n as usize).min(fx_cap());
    for i in 0..n {
        pos_set(i, fxdg_pos(i, n));
        mapped_store()[i / 32] |= 1 << (i % 32);
    }
    let mut id = Str64::new();
    let _ = id.push_str("fxdg");
    *addr_of_mut!(MAP_META) = Some((id, n as u32));
    n as u32
}

/// LED `i` of the synthetic `n`-LED map (metres, about a 1 m cube).
#[cfg(any(lm_cpu_400m, not(target_arch = "riscv32")))]
fn fxdg_pos(i: usize, n: usize) -> [f32; 3] {
    [
        ((i * 37) % 101) as f32 / 101.0 - 0.5,
        i as f32 / n as f32 - 0.5,
        ((i * 13) % 29) as f32 / 29.0 * 0.3 - 0.15,
    ]
}

/// TEST IMAGES ONLY (`LM_FXDG`): load `fxb` onto deck B, make it render and set the
/// crossfade to `pos` in linear RGB, the PPA blend on or off (SetCrossfade.ppa_blend).
/// `len` 0 just clears deck B and parks the crossfade at deck A.
///
/// # Safety
/// `fxb` must point to `len` readable bytes.
#[cfg(any(lm_cpu_400m, not(target_arch = "riscv32")))]
#[no_mangle]
pub unsafe extern "C" fn lm_fxdg_deck_b(fxb: *const u8, len: usize, pos: f32, ppa: bool) -> bool {
    if fxb.is_null() || len == 0 {
        fx_clear(DECK_B_IDX);
        player().set_crossfade(0.0, kp::COLOR_RGB);
        FX_XF_PPA = false;
        return true;
    }
    if fx_load(DECK_B_IDX, core::slice::from_raw_parts(fxb, len)).is_err() {
        return false;
    }
    fx_set_active(DECK_B_IDX, true);
    player().set_crossfade(pos as f64, kp::COLOR_RGB);
    FX_XF_PPA = ppa;
    true
}

/// Switch the P4's lane executor (`on` = 1 on, the default; 0 off: every LED on
/// the scalar VM), or with `on` < 0 just report. Writes a status line to `out`.
///
/// # Safety
/// `out` must point to `cap` writable bytes.
#[cfg(any(lm_cpu_400m, not(target_arch = "riscv32")))]
#[no_mangle]
pub unsafe extern "C" fn lm_fx_lanes(on: i32, out: *mut u8, cap: usize) -> usize {
    use core::fmt::Write as _;
    struct W<'a>(&'a mut [u8], usize);
    impl core::fmt::Write for W<'_> {
        fn write_str(&mut self, s: &str) -> core::fmt::Result {
            let n = s.len().min(self.0.len() - self.1);
            self.0[self.1..self.1 + n].copy_from_slice(&s.as_bytes()[..n]);
            self.1 += n;
            Ok(())
        }
    }
    if on >= 0 {
        fx_lanes::ON = on != 0;
    }
    if out.is_null() || cap == 0 {
        return 0;
    }
    let mut w = W(core::slice::from_raw_parts_mut(out, cap), 0);
    // The mask as the render task's self-test left it (0 until the first batch).
    let _ = write!(
        w,
        "fx lanes={} pie_mask={:#06x} batches lanes={} scalar={}",
        addr_of!(fx_lanes::ON).read() as u8,
        ledmapper_fx_vm::lanes::k::pie_mask(),
        addr_of!(fx_lanes::N_LANES).read(),
        addr_of!(fx_lanes::N_SCALAR).read()
    );
    w.1
}

/// Copy deck A's uniforms manifest into `out` (cap `cap`). Returns the manifest
/// length written, or -1 when no effect is loaded, or -2 when the manifest
/// doesn't fit `cap`.
///
/// # Safety
/// `out` must point to `cap` writable bytes.
#[no_mangle]
pub unsafe extern "C" fn lm_fx_manifest(out: *mut u8, cap: usize) -> i32 {
    if DECK_A.len == 0 {
        return -1;
    }
    let bytes = &(*addr_of!(DECK_A.bytes))[..DECK_A.len];
    let Ok(prog) = Program::parse(bytes) else {
        return -1;
    };
    let m = prog.manifest;
    if m.len() > cap {
        return -2;
    }
    if !out.is_null() && !m.is_empty() {
        core::ptr::copy_nonoverlapping(m.as_ptr(), out, m.len());
    }
    m.len() as i32
}

// -- perf-monitoring FFI (render loop pushes samples; loop() paces the push) --
// Single-threaded, under player_mutex like the rest. The C++ side owns the
// cycle counter (esp_cpu_get_cycle_count) + heap reads (esp_get_free_heap_size);
// it hands the integer results here. Tier-1 counts live in FX_* statics latched
// by lm_fx_update / lm_fx_shade during the frame.

/// Current perf tier (0 OFF, 1 BASIC, 2 FULL). The render loop reads this to
/// decide whether to sample at all; loop() reads it to decide whether to push
/// an unsolicited report.
///
/// # Safety
/// The global player must have been initialized by [`lm_player_init`] and
/// this must not be called reentrantly (single firmware thread).
#[no_mangle]
pub unsafe extern "C" fn lm_perf_mode() -> u32 {
    PERF_MODE
}

/// The unsolicited-push interval in ms (0 = poll-only). main.cpp coalesces the
/// push at this cadence, like the playback-save quiet timer.
///
/// # Safety
/// The global player must have been initialized by [`lm_player_init`] and
/// this must not be called reentrantly (single firmware thread).
#[no_mangle]
pub unsafe extern "C" fn lm_perf_interval_ms() -> u32 {
    PERF_INTERVAL_MS
}

/// The latched Tier-1 counters from the just-rendered frame (0 unless FULL):
/// opcodes retired in update() / across the shade sweep, and the stack
/// high-water. The render loop reads these into its PerfFrame push.
///
/// # Safety
/// The global player must have been initialized by [`lm_player_init`] and
/// this must not be called reentrantly (single firmware thread).
#[no_mangle]
pub unsafe extern "C" fn lm_perf_instr_update() -> u32 {
    FX_INSTR_UPDATE
}
/// # Safety
/// The global player must have been initialized by [`lm_player_init`] and
/// this must not be called reentrantly (single firmware thread).
#[no_mangle]
pub unsafe extern "C" fn lm_perf_instr_shade() -> u32 {
    FX_INSTR_SHADE
}
/// # Safety
/// The global player must have been initialized by [`lm_player_init`] and
/// this must not be called reentrantly (single firmware thread).
#[no_mangle]
pub unsafe extern "C" fn lm_perf_stack_max() -> u32 {
    FX_STACK_MAX as u32
}

/// Refresh the heap figures carried in the next PerfReport. Called by the render
/// loop right before lm_perf_push. `free` / `min_free` are esp_get_free_heap_size
/// / _minimum; `largest_free` is heap_caps_get_largest_free_block (the biggest
/// contiguous block, i.e. the real ceiling on a single allocation) — all read on
/// the C++ side.
///
/// # Safety
/// The global player must have been initialized by [`lm_player_init`] and
/// this must not be called reentrantly (single firmware thread).
#[no_mangle]
pub unsafe extern "C" fn lm_perf_set_heap(free: u32, min_free: u32, largest_free: u32) {
    PERF_HEAP_FREE = free;
    PERF_HEAP_MIN_FREE = min_free;
    PERF_HEAP_LARGEST_FREE = largest_free;
}

/// Push one rendered effect frame's Tier-0 cycle spans (+ the latched Tier-1
/// counts) into the perf ring. `overran` marks a frame whose frame+show cycles
/// exceeded the budget (counted since-drain). Cheap ring write — the render task
/// calls it unconditionally once per frame while a perf mode is active.
///
/// # Safety
/// The global player must have been initialized by [`lm_player_init`] and
/// this must not be called reentrantly (single firmware thread).
#[no_mangle]
pub unsafe extern "C" fn lm_perf_push(
    seq: u32,
    update_cycles: u32,
    shade_cycles: u32,
    frame_cycles: u32,
    show_cycles: u32,
    led_count: u32,
    overran: bool,
) {
    let ring = &mut *addr_of_mut!(PERF_RING);
    if overran {
        ring.overruns = ring.overruns.saturating_add(1);
    }
    ring.push(PerfSample {
        seq,
        update_cycles,
        shade_cycles,
        frame_cycles,
        show_cycles,
        led_count,
        // Tier-1 counts ride only when FULL latched them this frame.
        instr_update: FX_INSTR_UPDATE,
        instr_shade: FX_INSTR_SHADE,
        stack_max: FX_STACK_MAX as u32,
    });
}

/// Record that the render task skipped a scheduled frame (fell behind). Counted
/// since the last PerfReport drain (dropped_frames).
///
/// # Safety
/// The global player must have been initialized by [`lm_player_init`] and
/// this must not be called reentrantly (single firmware thread).
#[no_mangle]
pub unsafe extern "C" fn lm_perf_note_dropped() {
    let ring = &mut *addr_of_mut!(PERF_RING);
    ring.dropped_frames = ring.dropped_frames.saturating_add(1);
}

/// Build an UNSOLICITED PerfReport (same rollup + drain as the get_perf_report
/// reply) into `out`, for main.cpp to ship at the configured interval while a
/// perf mode is active. Returns the encoded length, 0 if perf is OFF (nothing
/// to push) or -2 if `out_cap` is too small. Drains the ring like a poll would,
/// so it and get_perf_report share the same no-loss discipline.
///
/// # Safety
/// `out` must point to `out_cap` writable bytes.
#[no_mangle]
pub unsafe extern "C" fn lm_perf_build_report(out: *mut u8, out_cap: usize) -> i32 {
    if out.is_null() {
        return -1;
    }
    if PERF_MODE == PERF_OFF {
        return 0;
    }
    let reply = build_perf_report();
    encode_reply(&reply, out, out_cap)
}

// -- Memory-mode tracking (docs/design/memory-regions.md, integration step 1) --
//
// The firmware's mode switches are checked against the sysmode model, LOG-ONLY:
// the loop hands lm_mode_observe a snapshot of what it sees; the tracker derives
// the model events and applies them through sysmode::step. A refusal (the device
// took a transition the model calls unreachable) is reported to the caller to
// log once per kind, counted in LM_MODE, and the axis is forced so tracking
// continues. LM_MODE is a fixed-layout static a JTAG watcher can read without
// disturbing the device (no network reporting).

use ledmapper_sysmode::observe::{event_code, refuse_code, state_code, Observed, Stats, Tracker};
use ledmapper_sysmode::SysMode;

/// Video is "streaming" while a set_texture frame arrived within this long.
const VIDEO_QUIET_MS: i64 = 2000;
static mut LAST_TEXTURE_MS: Option<i64> = None;

static mut MODE: Tracker = Tracker::new(SysMode::BOOT_UNPROVISIONED);

/// The tracker's counters, mirrored after every observation (fixed C layout;
/// read over JTAG by symbol, see ledmapper_sysmode::observe::Stats).
#[no_mangle]
pub static mut LM_MODE: Stats = Stats {
    polls: 0,
    accepted: 0,
    refused: 0,
    refused_by_kind: [0; 4],
    unmodeled: 0,
    state: 0,
    last_refusal: 0,
};

/// One refused (or unmodeled) transition, for the caller to log:
/// `state` = sysmode state_code before it, `event` = index in Event::ALL (0xff
/// = a change no event models), `why` = refuse code (0xff = unmodeled).
#[repr(C)]
pub struct LmModeRefusal {
    pub state: u32,
    pub event: u32,
    pub why: u32,
}

/// The network-side facts only the transport knows.
#[repr(C)]
pub struct LmNetObserved {
    pub creds: bool,
    pub leased: bool,
    pub ble_connected: bool,
    pub wss: bool,
    pub upload: bool,
}

/// Start tracking from the boot state, after fs_replay restored (or didn't) a
/// map and an effect. WiFi credentials are RAM-only, so boot is unprovisioned.
///
/// # Safety
/// Single firmware thread (loopTask), after [`lm_player_init`].
#[no_mangle]
pub unsafe extern "C" fn lm_mode_boot() {
    let mut boot = SysMode::BOOT_UNPROVISIONED;
    if lm_map_len() > 0 {
        boot.map = true;
    }
    if lm_fx_loaded() {
        boot.activity = ledmapper_sysmode::Activity::Effect { video: false, deck_b: false };
    }
    (*addr_of_mut!(MODE)).reset(boot);
    *addr_of_mut!(LM_MODE) = (*addr_of!(MODE)).stats;
}

/// Whether the open client session is doing something a session takeover must not cut
/// (#444; netstack_transport.cpp): a mapping pattern running (the client's camera is
/// capturing it), the FX debugger holding a pause, or a texture/video stream within the last
/// VIDEO_QUIET_MS. The transport only asks once the client has also been quiet for a while.
///
/// # Safety
/// Single firmware thread, under the player mutex.
#[no_mangle]
pub unsafe extern "C" fn lm_session_busy(now_ms: i64) -> bool {
    let p = player();
    let mapping = p.pattern_timing().is_some() || p.counting_len() > 0;
    let video = LAST_TEXTURE_MS.is_some_and(|t| now_ms.wrapping_sub(t) < VIDEO_QUIET_MS);
    mapping || video || lm_fxdbg_paused()
}

/// The session was handed to another client (netstack_transport.cpp): end what the old one
/// left on the lamp (a mapping or test pattern, a debugger pause), so its effect plays
/// again. True if there was any.
///
/// # Safety
/// Single firmware thread, under the player mutex.
#[no_mangle]
pub unsafe extern "C" fn lm_session_handover() -> bool {
    let pattern = player().end_patterns();
    let paused = lm_fxdbg_paused();
    if paused {
        fxdbg::resume("disconnect");
    }
    pattern || paused
}

/// Observe the device now (`now_ms`: millis) and track it through the model.
/// Writes up to `cap` refusals into `out` and returns how many occurred (may
/// exceed `cap`). Cheap: a handful of compares when nothing changed.
///
/// # Safety
/// `net` points to a valid struct; `out` to `cap` writable entries (or is null
/// with cap 0). Single firmware thread, under the player mutex.
#[no_mangle]
pub unsafe extern "C" fn lm_mode_observe(
    net: *const LmNetObserved,
    now_ms: i64,
    out: *mut LmModeRefusal,
    cap: usize,
) -> u32 {
    if net.is_null() {
        return 0;
    }
    let n = &*net;
    let p = player();
    let effect = lm_fx_loaded();
    let video = effect
        && n.wss
        && LAST_TEXTURE_MS.is_some_and(|t| now_ms.wrapping_sub(t) < VIDEO_QUIET_MS);
    let o = Observed {
        creds: n.creds,
        leased: n.leased,
        ble_connected: n.ble_connected,
        wss: n.wss,
        upload: n.upload,
        mapping: p.pattern_timing().is_some() || p.counting_len() > 0,
        effect,
        video,
        deck_b: deck(DECK_B_IDX).is_some_and(|d| (*d).loaded()),
        map: lm_map_len() > 0,
    };
    let mut count = 0u32;
    (*addr_of_mut!(MODE)).observe(o, |r| {
        if (count as usize) < cap && !out.is_null() {
            *out.add(count as usize) = LmModeRefusal {
                state: state_code(r.from),
                event: r.event.map_or(0xff, event_code),
                why: r.why.map_or(0xff, refuse_code),
            };
        }
        count += 1;
    });
    *addr_of_mut!(LM_MODE) = (*addr_of!(MODE)).stats;
    count
}

/// Apply one explicit model event (index in `ledmapper_sysmode::Event::ALL`).
/// Returns 0 if the model accepts it, 1 + the refuse code if it refuses, -1 for
/// an unknown event. Log-only like lm_mode_observe: nothing is gated on it yet.
///
/// # Safety
/// Single firmware thread.
#[no_mangle]
pub unsafe extern "C" fn lm_mode_event(event: u32) -> i32 {
    let Some(&e) = ledmapper_sysmode::Event::ALL.get(event as usize) else {
        return -1;
    };
    let r = (*addr_of_mut!(MODE)).event(e);
    *addr_of_mut!(LM_MODE) = (*addr_of!(MODE)).stats;
    match r {
        Ok(_) => 0,
        Err(why) => 1 + refuse_code(why) as i32,
    }
}

// -- framerate autoscaler render-side accessors (FUG-82) ---------------------

/// Account for one rendered effect frame whose measured cost was `cost_us`
/// (update + shade of every rendering deck incl. the crossfade blend, or the
/// strip transmit if longer — they overlap). Returns how many ms the render task
/// sleeps before the next frame (period − work, never less than the controller's
/// minimum yield; after an overrunning frame, the bounded-duty-cycle slice that
/// keeps the network, sensors and TLS serviced). An effect that can't hold its
/// floor / pinned rate keeps rendering — never parked — and its lag state is
/// pushed to the app once as an advisory. Restarts the search first when what
/// renders changed since the last frame.
///
/// The strip comes with it: `wire_leds` LEDs clocked out one after another (the
/// longest channel — both go out in parallel), whose WS2812 wire time
/// (`ledmapper_fps::wire_frame_us`) caps the ladder at what the wire can carry,
/// and the `leds` the frame shaded set the floor
/// (`ledmapper_fps::floor_fps_for`: past 512 LEDs a heavy effect steps down to a
/// steady slower rung).
///
/// `cpu_us` is the frame's render COMPUTE (update + shade + blend, no waits, no
/// transmit; 0 = unknown): the frame then sleeps at least the network's share of
/// it (`ledmapper_fps::net_share_ms`), and a rung that can't hold the compute plus
/// that share is a miss, so the effect steps down rather than starving the
/// netstack loop that runs below render (1.12.3: near-budget effects left it
/// 1-3 ms a frame and new clients could no longer connect).
///
/// # Safety
/// Render task, under the player_mutex (single-threaded player state).
#[no_mangle]
pub unsafe extern "C" fn lm_fps_on_frame(
    cost_us: u32,
    cpu_us: u32,
    wire_leds: u32,
    leds: u32,
) -> u32 {
    let c = &mut *addr_of_mut!(FPS);
    if FPS_SEEN_GEN != FPS_GEN {
        FPS_SEEN_GEN = FPS_GEN;
        c.reset();
    }
    c.set_wire_us(ledmapper_fps::wire_frame_us(wire_leds));
    c.set_leds(leds);
    c.on_frame_cpu(cost_us, cpu_us).delay_ms
}

// -- the crossfade hold (D-692) ----------------------------------------------------
// While a glide (or a crossfade left between the decks) runs, both decks shade every
// frame: the frame costs both effects plus the blend. The autoscaler alone found that
// out a rung per 30-frame window, through late frames (mesh_effect r2: 20-38 ms frames
// at 80 fps on every glide). Instead the rate drops BEFORE the first two-deck frame (a
// scheduled glide is known a frame ahead) to what the two decks' MEASURED compute
// holds, stays there steady while both shade, and comes back when one deck is left.
//
// Measured, not guessed: every frame's render compute is filed under what shaded it
// (deck A alone, deck B alone, or both), keyed by the decks' programs; a deck's cost
// is known once it has shaded alone (the effect showing before the glide; the previous
// one on a glide back), the pair's once a two-deck frame ran. A deck never measured
// yet (a new effect arriving) is assumed to cost what the other does until the first
// two-deck frame measures the pair: the controller then re-fits to that at once.

/// What shaded the frame being rendered: bit 0 deck A, bit 1 deck B (lm_fx_update).
static mut XF_FRAME_DECKS: u8 = 0;
/// Device ms of the earliest queued glide (set_crossfade{duration_ms} on SCHED), or
/// i64::MAX: the hold starts the frame before it.
static mut XF_GLIDE_DUE: i64 = i64::MAX;

#[derive(Clone, Copy)]
struct XfCost {
    /// A deck's compute shading alone (EWMA µs, 0 = not measured), for program `key`.
    one: [(u32, u32); 2],
    /// Both decks' compute (EWMA µs, 0 = not measured), for the program pair `key`.
    two: (u32, u32),
}
static mut XF_COST: XfCost = XfCost { one: [(0, 0); 2], two: (0, 0) };

/// How far an on-arrival glide between two loaded decks starts ahead (ms): one frame
/// at the current rate and a little, so a frame runs first whose hold (lm_fx_xf_frame's
/// lookahead) paces the glide's first two-deck frame for both. 0 with one deck: nothing
/// to hold for, the glide starts at once (as before).
unsafe fn xf_arrival_lead_ms() -> i64 {
    if xf_key(DECK_A_IDX) == 0 || xf_key(DECK_B_IDX) == 0 {
        return 0;
    }
    let fps = (*addr_of!(FPS)).current_fps().max(1);
    (1000 / fps as i64 + 5).min(60)
}

/// The SCHED due times moved (a clock step / time-base shift): the glide's too.
unsafe fn xf_glide_shift(delta: i64) {
    if XF_GLIDE_DUE != i64::MAX {
        XF_GLIDE_DUE = XF_GLIDE_DUE.saturating_add(delta);
    }
}

/// Which decks shade this frame, as fx_shade_decks decides it.
unsafe fn fx_frame_decks(b_loaded: bool) -> u8 {
    let a = (*addr_of!(DECK_A)).renders();
    if !b_loaded {
        return a as u8;
    }
    let t = FX_XF_POS;
    let b = deck_renders(DECK_B_IDX);
    let sa = a && !(b && t >= 1.0);
    let sb = b && !(a && t <= 0.0);
    sa as u8 | (sb as u8) << 1
}

/// The program on deck `d` (FNV-1a of its id and length; 0 = none).
unsafe fn xf_key(d: usize) -> u32 {
    let Some(p) = deck(d) else { return 0 };
    if !(*p).loaded() {
        return 0;
    }
    let mut h: u32 = 0x811c_9dc5 ^ (*p).len as u32;
    for &c in &(*p).id[..(*p).id_len] {
        h = (h ^ c as u32).wrapping_mul(0x0100_0193);
    }
    h | 1
}

/// Fold one sample into a keyed EWMA (a new key starts over).
fn xf_ewma(slot: &mut (u32, u32), key: u32, us: u32) {
    if slot.1 != key || slot.0 == 0 {
        *slot = (us, key);
    } else {
        slot.0 = (slot.0 * 3 + us) / 4;
    }
}

/// The measured cost of deck `d` alone for its current program (0 = unknown).
unsafe fn xf_one(c: &XfCost, d: usize) -> u32 {
    let k = xf_key(d);
    if k != 0 && c.one[d].1 == k { c.one[d].0 } else { 0 }
}

/// File the frame's render compute and set the controller's crossfade hold for the
/// next one: a glide queued within `period_ms` of this frame's time (two of the rung's
/// periods: the lookahead) holds already, so its first two-deck frame is paced for both.
/// Returns the hold's compute (0 = none), for the log.
///
/// # Safety
/// Render task, under the player_mutex, after the frame's lm_fx_update.
#[no_mangle]
pub unsafe extern "C" fn lm_fx_xf_frame(cpu_us: u32, period_ms: u32) -> u32 {
    let now_ms = sched_ffi::frame_ms();
    let c = &mut *addr_of_mut!(XF_COST);
    let (ka, kb) = (xf_key(DECK_A_IDX), xf_key(DECK_B_IDX));
    let pair = (ka ^ kb.rotate_left(16)) | 1;
    if cpu_us > 0 {
        match XF_FRAME_DECKS {
            1 => xf_ewma(&mut c.one[DECK_A_IDX], ka, cpu_us),
            2 => xf_ewma(&mut c.one[DECK_B_IDX], kb, cpu_us),
            3 => xf_ewma(&mut c.two, pair, cpu_us),
            _ => {}
        }
    }
    if XF_GLIDE_DUE <= now_ms {
        XF_GLIDE_DUE = i64::MAX; // started (an on-arrival glide's; SCHED clears its own)
    }
    let soon = XF_GLIDE_DUE != i64::MAX && XF_GLIDE_DUE - now_ms <= period_ms as i64;
    let both = XF_FRAME_DECKS == 3;
    let want = both || soon || (sched_ffi::xf_ramping() && kb != 0 && ka != 0);
    let (a, b) = (xf_one(c, DECK_A_IDX), xf_one(c, DECK_B_IDX));
    let hold = if !want {
        0
    } else if c.two.1 == pair && c.two.0 > 0 {
        c.two.0
    } else {
        // A deck not measured alone yet: assume it costs what the other does; the blend
        // is a few % on top.
        let (a, b) = (if a == 0 { b } else { a }, if b == 0 { a } else { b });
        let est = a.saturating_add(b);
        let est = if est == 0 { cpu_us.saturating_mul(2) } else { est };
        est + est / 16
    };
    // Coming back: what the deck left showing costs (the glide's end decides which).
    let left_b = player().crossfade() >= 0.5;
    let release = match (left_b, a, b) {
        (false, a, _) if a > 0 => a,
        (true, _, b) if b > 0 => b,
        _ if c.two.1 == pair => c.two.0.saturating_sub(if left_b { a } else { b }),
        _ => 0,
    };
    (*addr_of_mut!(FPS)).set_hold_cpu(hold, release);
    hold
}

/// True while the crossfade hold is in effect (the fps_state / [ft] log).
///
/// # Safety
/// Under the player_mutex.
#[no_mangle]
pub unsafe extern "C" fn lm_fps_held() -> bool {
    (*addr_of!(FPS)).held()
}

/// The sleep (ms) a frame owes the lower-priority tasks after `cpu_us` of render
/// compute at the controller's current duty (`ledmapper_fps::net_share_ms_at`:
/// 80%, 50% while a reserve is held): main.cpp floors its wall-clock re-pacing
/// with it.
///
/// # Safety
/// Under the player_mutex.
#[no_mangle]
pub unsafe extern "C" fn lm_fps_net_share_ms(cpu_us: u32) -> u32 {
    (*addr_of!(FPS)).share_ms(cpu_us)
}

/// Hold (or release) the reserved slice for background work (D-460,
/// `FpsController::set_reserve`), on a mesh frame grid of `grid_us` (0 = none).
/// Takes effect on the next `lm_fps_on_frame`.
///
/// # Safety
/// Render task, under the player_mutex.
#[no_mangle]
pub unsafe extern "C" fn lm_fps_set_reserve(on: bool, grid_us: u32) {
    let c = &mut *addr_of_mut!(FPS);
    c.set_grid_us(grid_us);
    c.set_reserve(on);
}

/// True while a reserve is in effect (the rung is the reserve's).
///
/// # Safety
/// Under the player_mutex.
#[no_mangle]
pub unsafe extern "C" fn lm_fps_reserved() -> bool {
    (*addr_of!(FPS)).reserved()
}

/// The render generation (FPS_GEN): bumped by every change to what renders.
///
/// # Safety
/// Under the player_mutex.
#[no_mangle]
pub unsafe extern "C" fn lm_fx_render_gen() -> u32 {
    FPS_GEN
}

/// The rate the effect runs at now: the autoscaler's rung, or the rate it
/// really achieves while lagging below it.
///
/// # Safety
/// Under the player_mutex.
#[no_mangle]
pub unsafe extern "C" fn lm_fps_current_fps() -> u32 {
    (*addr_of!(FPS)).current_fps()
}

/// The autoscaler's view for the render telemetry (telemetry.h, #1424): the rung it paces
/// to, the rate its last window measured (0: none yet), lagging (0/1) and its resets since
/// boot (effect reloads; each puts the rung back to 30). Null pointers are skipped.
///
/// # Safety
/// Under the player_mutex; each pointer null or valid.
#[no_mangle]
pub unsafe extern "C" fn lm_fps_telemetry(rung: *mut u32, achieved: *mut u32, lagging: *mut u32, resets: *mut u32) {
    let c = &*addr_of!(FPS);
    for (p, v) in [(rung, c.rung_fps()), (achieved, c.achieved_fps()), (lagging, c.lagging() as u32), (resets, c.resets())] {
        if !p.is_null() {
            *p = v;
        }
    }
}

/// Per-frame overrun budget in CPU cycles for the current target rung (cpu_hz /
/// rung fps); the render loop flags a perf-ring overrun against it.
///
/// # Safety
/// Under the player_mutex.
#[no_mangle]
pub unsafe extern "C" fn lm_fps_budget_cycles() -> u32 {
    PERF_CPU_HZ / (*addr_of!(FPS)).rung_fps().max(1)
}

/// Whether the effect's lag state changed since it was last reported (read +
/// update): loop() then pushes one unsolicited fps_state — an advisory ("this
/// effect runs below its target"), never a stop. `*lagging` gets the new state.
///
/// # Safety
/// Under the player_mutex; `lagging` may be null.
#[no_mangle]
pub unsafe extern "C" fn lm_fps_take_lag_notify(lagging: *mut bool) -> bool {
    let now = (*addr_of!(FPS)).lagging();
    if !lagging.is_null() {
        *lagging = now;
    }
    if now == FPS_LAG_REPORTED {
        return false;
    }
    FPS_LAG_REPORTED = now;
    true
}

/// Encode the error a map / topology upload gets when its flash commit (main.cpp, writer
/// task) did not land: `full` the littlefs had no room (storage_full), else a write error
/// (map_not_saved); `superseded` a newer upload of the same kind replaced it before its commit
/// (map_superseded). Either way the stored map is the previous one; the upload's own map stays
/// live until the next boot. Its length, -1 bad args, -2 `cap` too small.
///
/// # Safety
/// `out` writable for `cap`.
#[no_mangle]
pub unsafe extern "C" fn lm_encode_map_not_saved(full: bool, superseded: bool, out: *mut u8, cap: usize) -> i32 {
    if out.is_null() {
        return -1;
    }
    let e = if superseded {
        fx_error("map_superseded", "A newer upload replaced this one before it was saved")
    } else if full {
        fx_error("storage_full", "The lamp's storage is full: this upload was not saved and the stored map is unchanged")
    } else {
        fx_error("map_not_saved", "The lamp could not write this upload: it was not saved and the stored map is unchanged")
    };
    encode_reply(&e, out, cap)
}

/// Encode the live FpsState into `out` (the unsolicited lag-change push).
/// Returns the encoded length, -1 bad args, -2 out_cap too small.
///
/// # Safety
/// `out` must point to `out_cap` writable bytes; under the player_mutex.
#[no_mangle]
pub unsafe extern "C" fn lm_fps_build_state(out: *mut u8, out_cap: usize) -> i32 {
    if out.is_null() {
        return -1;
    }
    encode_reply(&build_fps_state(), out, out_cap)
}
