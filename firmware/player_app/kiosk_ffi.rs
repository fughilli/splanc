//! Kiosk mode (docs/design/kiosk-mode.md): a public, locked-down mode for
//! unattended installs.
//!
//! While the kiosk is ENABLED and the connection a message came in on is not
//! owner-unlocked, a visitor may only play: deploy / switch effects, set
//! uniforms (live too), crossfade, blend keypoints, stream textures, set the
//! brightness, and read-only queries. Everything else is refused with
//! `Error{code: "kiosk_locked"}` ([`lm_kiosk_gate`], called by main.cpp for
//! EVERY network message — wss, BLE, ws:81 — before any handler, OTA included).
//! Nothing a locked message does is persisted (main.cpp's persist_if_upload asks
//! [`lm_kiosk_msg_locked`]), and Improv Wi-Fi provisioning is refused while the
//! kiosk is enabled ([`lm_kiosk_enabled`]).
//!
//! Every allowed visitor op that changes the show counts as ACTIVITY: after
//! `idle_timeout_s` without any, [`lm_kiosk_tick`] asks the firmware to revert
//! to the ATTRACT snapshot — the owner's deck-A effect + its uniforms + a
//! default brightness, captured by `set_kiosk_config{capture_attract_from_current}`
//! and persisted to littlefs (the firmware writes the frames this module encodes:
//! [`lm_kiosk_encode_attract`]). The device boots into the attract snapshot too.
//!
//! The owner unlocks ONE connection (`kiosk_unlock{secret}`): the BLE link or the
//! wss session, until it drops ([`lm_kiosk_tick`] sees the edge). The USB serial
//! console's `kiosk off` is the recovery path ([`lm_kiosk_console`]), and so is switching
//! the lamp off and on in a set rhythm (power_rhythm_core.h, [`lm_kiosk_power_unlock`]). On the P4 player
//! every front-end link session is a connection of its own ([`SRC_LINK2`],
//! [`SRC_LINK3`], [`lm_kiosk_tick_conns`]), and the P4 tells its front end which ones
//! are unlocked ([`lm_kiosk_unlocked`]): the C6 answers the mesh's arms itself.
//!
//! **Kiosk v2** (docs/design/kiosk-mode.md "Visitors", D-715..D-720):
//!
//! - **The guest pass** (D-715): 16 random bytes made ON the device (`rotate_guest_pass`,
//!   or set mesh-wide with `guest_pass`), with a generation, an optional expiry and the
//!   `guest_pass_required` switch. A visitor presents it once per connection
//!   (`kiosk_visitor_hello`, rate limited like the owner unlock); while it is required, a
//!   Play op from a connection without it is refused `kiosk_pass_required`. The pass is a
//!   play permission, never an owner credential: it is only ever sent to an owner-unlocked
//!   connection's own reply (the app builds the QR from it).
//! - **The kiosk effects**: the stored effects visitors may switch between (up to 8, kept
//!   as id hashes; none = every stored effect). A visitor's load_stored_effect of another
//!   is refused `kiosk_not_allowed`.
//! - **The return to the show**: after the last visitor connection closed AND the idle
//!   timeout ran out (a connected visitor holds it, up to 10x the timeout as a backstop),
//!   or when the visitor taps "Back to the show" (`loop_control{resume}`), the lamp
//!   CROSSFADES (never cuts) to the running loop's current entry (`loop_on_idle`), else to
//!   the attract snapshot loaded onto the hidden deck, and restores the brightness the show
//!   had. Once the fade is over, every deck a visitor's own effect is on (a SCRATCH deck:
//!   a visitor's `submit_effect`, never stored) is unloaded ([`lm_kiosk_wipe_poll`]).
//! - **One visitor at a time** (D-719): a BLE central that is not owner-unlocked and has
//!   not played for 60 s is disconnected ([`TICK_DROP_BLE`]), so the next phone can connect.
//! - **The whole group** (D-720): a visitor's play goes to the kiosk's mesh group through
//!   `mesh_send` (the mesh gateway, mesh_gw.rs), with the visitor scope only. Members get it
//!   on the mesh's `VISITOR` port and dispatch it as source [`SRC_MESH_VISITOR`]: through
//!   this gate, under THEIR kiosk config (on, `visitor_mesh`), never persisted, scratch
//!   flagged; they return to the show on the gateway's relayed `loop_control{resume}`, on
//!   the same frame (their own timer waits [`MESH_GRACE_MS`] longer as a fallback).
//!
//! Everything runs on the loop task (the gate + handler under the player mutex,
//! the pollers right after), so plain statics, like wifi_ffi.rs.

use core::ptr::{addr_of, addr_of_mut};

use ledmapper_store::parse_upload_chunk;

use super::{
    client_arm, deck_renders, one_arm::one_arm, fx_clear, fx_set_active, player, sched_ffi, submit_effect_view, write_arm,
    CArm, PbOut, DECK_A, DECK_A_IDX, DECK_B_IDX, FX_JIT_N, FX_JIT_ORIG,
};

/// ClientMessage arms of the kiosk messages.
pub(crate) const ARM_GET_KIOSK_STATUS: u32 = 92;
pub(crate) const ARM_SET_KIOSK_CONFIG: u32 = 93;
pub(crate) const ARM_KIOSK_UNLOCK: u32 = 94;
/// A visitor's guest pass (feature "kiosk_pass"): the visitor's unlock, so a read.
pub(crate) const ARM_KIOSK_VISITOR_HELLO: u32 = 154;
/// submit_module (LED groups, feature "fx_link").
pub(crate) const ARM_SUBMIT_MODULE: u32 = 144;
/// Loop mode (docs/design/loop-mode.md): get_loops is a read; set_loop / delete_loop /
/// loop_control (150, 151, 153) stay refused until the loop engine classifies them.
pub(crate) const ARM_GET_LOOPS: u32 = 152;
/// loop_control: `resume` is the visitor's "Back to the show" (Play); the rest Refuse.
pub(crate) const ARM_LOOP_CONTROL: u32 = 153;
/// LoopAction RESUME.
const LOOP_RESUME: i32 = 5;
/// mesh_send: a visitor's play for the whole group (D-720), gated on its inner.
pub(crate) const ARM_MESH_SEND: u32 = 99;
/// ServerMessage.kiosk_status / ServerMessage.error.
const SRV_KIOSK_STATUS: u32 = 52;
const SRV_ERROR: u32 = 9;

/// KioskEvent.
pub const EVENT_NONE: u8 = 0;
pub const EVENT_REVERTED: u8 = 1;
pub const EVENT_ACTIVITY: u8 = 2;
pub const EVENT_CONFIG: u8 = 3;

/// Message sources (which connection a frame came in on): unlock is per source.
pub const SRC_INTERNAL: u8 = 0;
pub const SRC_WSS: u8 = 1;
pub const SRC_BLE: u8 = 2;
/// The P4 player's second and third front-end link sessions (link_transport.cpp: the C6
/// serves several wss sessions; the first is [`SRC_WSS`], the BLE central [`SRC_BLE`]).
/// Never used on a C6 player. Pushes other than the kiosk's (power) treat them as wss.
pub const SRC_LINK2: u8 = 3;
pub const SRC_LINK3: u8 = 4;
/// A kiosk visitor's play relayed over the mesh from the gateway lamp (D-720, the mesh's
/// `VISITOR` port): gated under THIS lamp's kiosk config, as a visitor with a valid pass.
pub const SRC_MESH_VISITOR: u8 = 5;
const N_SRC: usize = 6;
/// The connection sources a phone holds (not internal, not the mesh).
const PHONE_SRCS: [u8; 4] = [SRC_WSS, SRC_BLE, SRC_LINK2, SRC_LINK3];

pub const DEFAULT_TIMEOUT_S: u32 = 120;
pub const MIN_TIMEOUT_S: u32 = 10;
pub const MAX_TIMEOUT_S: u32 = 86_400;
pub const MAX_SECRET: usize = 32;
pub const MAX_NAME: usize = 64;
/// A wrong unlock secret locks unlocking out for this long (brute-force brake).
pub const UNLOCK_LOCKOUT_MS: u32 = 2_000;
/// The guest pass (D-715): 16 random bytes (22 base64url characters in the QR).
pub const PASS_LEN: usize = 16;
/// The kiosk effects (by stored effect id).
pub const MAX_KIOSK_EFFECTS: usize = 8;
/// D-719: a locked BLE central that has not played for this long gives way to the next phone.
pub const VISITOR_IDLE_MS: u32 = 60_000;
/// A visitor still connected holds the return to the show, up to this many idle timeouts.
pub const BACKSTOP_FACTOR: u32 = 10;
/// The return to the attract show: a crossfade this long (the loop uses its entry's fade).
pub const REVERT_FADE_MS: u32 = 2_000;
/// A mesh member that played a relayed visitor's look waits this long past its own timeout
/// for the gateway's return (so the whole group fades back on one frame), then goes alone.
pub const MESH_GRACE_MS: u32 = 30_000;
/// The wipe gives up waiting for the scratch deck to fade out after this long.
pub const WIPE_GIVE_UP_MS: u32 = 20_000;

/// What the gate does with an arm while the connection is locked.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Class {
    /// A read-only query: passes, not activity.
    Read,
    /// A visitor op that changes the show: passes, restarts the idle timer.
    Play,
    /// Refused with kiosk_locked.
    Refuse,
}

/// The UploadChunk.Kind of a sharded effect upload (the only kind a visitor may send).
const UPLOAD_KIND_EFFECT: u32 = 2;

/// Classify ClientMessage arm `arm` (the frame is consulted only for upload_chunk,
/// whose kind decides). Unknown / future arms are refused: a new arm must be
/// classified here to be usable on a locked kiosk.
pub fn classify(arm: u32, frame: &[u8]) -> Class {
    match arm {
        // hello, time_sync_ping, the Pi status/pattern/live-map/solve queries,
        // get_playback, get_frame_timing, get_stored_map (the map download),
        // get_effect_uniforms, set_perf / get_perf_report (perf readout),
        // get_hardware_config, get_color_correction, list_effects, set_time_base
        // (a shared clock, runtime only), list/get_keypoint, get_tls_info,
        // get_sensors, get_driver_state, get_capture_profile, get_ota_status,
        // get_wifi_policy, get_kiosk_status, kiosk_unlock, get_clock, and
        // set_wall_clock (D-569: a visitor's push only fills in an UNSET clock,
        // enforced by clock_ffi.rs; the owner's time is never moved by it).
        1 | 2 | 9 | 10 | 11 | 12 | 18 | 19 | 20 | 24 | 25 | 26 | 34 | 35 | 36 | 38 | 42 | 43 | 45 | 48 | 53
        | 56 | 74 | 91 | ARM_GET_KIOSK_STATUS | ARM_KIOSK_UNLOCK => Class::Read,
        super::clock_ffi::ARM_SET_WALL_CLOCK | super::clock_ffi::ARM_GET_CLOCK => Class::Read,
        // Schedules: visitors may read them; set / delete (and set_clock_config) are the owner's.
        super::sched_ffi::ARM_GET_SCHEDULE => Class::Read,
        // list_stored_effects (the effect store).
        super::effect_store::ARM_LIST_STORED_EFFECTS => Class::Read,
        // get_loops, and the visitor's guest pass.
        ARM_GET_LOOPS | ARM_KIOSK_VISITOR_HELLO => Class::Read,
        // submit_effect{store} writes the effect store: the owner's.
        21 if submit_stores(frame) => Class::Refuse,
        // set_playback, submit_effect, set_effect, set_uniforms (live too),
        // set_texture, set_brightness (no cap), set_crossfade, blend_keypoints,
        // load_stored_effect (play one of the owner's stored effects).
        17 | 21 | 22 | 23 | 28 | 31 | 39 | 44 | super::effect_store::ARM_LOAD_STORED_EFFECT => Class::Play,
        // loop_control{resume}: the visitor's "Back to the show". Play / stop / skip /
        // pause, set_loop and delete_loop are the owner's.
        ARM_LOOP_CONTROL if is_resume(frame) => Class::Play,
        // submit_module (144): a visitor's effect may use the lamp's LED groups as they are
        // (D-832, read-only). The module only links what is loaded and is never kept for a
        // locked connection (gm.rs). submit_groups (143) stays the owner's: it falls through.
        ARM_SUBMIT_MODULE => Class::Play,
        // upload_chunk: only a sharded effect upload (the BLE path for a big .fxb).
        29 => match parse_upload_chunk(frame) {
            Ok(Some(c)) if c.kind == UPLOAD_KIND_EFFECT => Class::Play,
            _ => Class::Refuse,
        },
        // Everything else: mapping, map / topology / pose uploads, led count,
        // rename, hardware / colour config, set_jit, set_fps, keypoint writes,
        // sensors / drivers, OTA, the FX debugger, Wi-Fi policy, kiosk config,
        // delete_stored_effect, the loops' writes, the mesh (a visitor's mesh_send is
        // decided by the gate: [`visitor_mesh_inner`]).
        _ => Class::Refuse,
    }
}

/// Whether `frame` is a submit_effect{store: true} (an effect-store write).
fn submit_stores(frame: &[u8]) -> bool {
    matches!(client_arm(frame), Some(CArm::SubmitEffect(m)) if m.store())
}

/// Whether a Play-class `frame` (envelope arm `arm`) carries a visitor's OWN effect: a
/// submit_effect (never stored), a sharded effect upload, or a mesh_send of one. With
/// "AI for visitors" off (D-751) only the kiosk's list plays for a visitor.
fn visitor_own_effect(arm: u32, frame: &[u8]) -> bool {
    match arm {
        21 | 29 => true,
        ARM_MESH_SEND => matches!(visitor_mesh_inner(frame).and_then(client_arm), Some(CArm::SubmitEffect(_))),
        _ => false,
    }
}

const OWN_OFF: &str = "this kiosk plays only its own effects for visitors (AI for visitors is off)";

/// Whether `frame` is a loop_control{resume}.
fn is_resume(frame: &[u8]) -> bool {
    matches!(client_arm(frame), Some(CArm::LoopControl(m)) if m.action() == LOOP_RESUME)
}

/// A visitor's mesh_send (D-720): the inner ClientMessage when it is in the visitor scope
/// (the same list the members check: splanc_mesh::gateway::visitor_arm), else None.
pub fn visitor_mesh_inner(frame: &[u8]) -> Option<&[u8]> {
    let Some(CArm::MeshSend(m)) = client_arm(frame) else { return None };
    let inner = m.inner();
    one_arm(inner)?;
    match client_arm(inner)? {
        CArm::SetEffect(_) | CArm::SetUniforms(_) | CArm::SetBrightness(_) | CArm::SetCrossfade(_) | CArm::BlendKeypoints(_) => {
            Some(inner)
        }
        CArm::LoadStoredEffect(_) => Some(inner),
        CArm::SubmitEffect(s) if !s.store() => Some(inner),
        CArm::LoopControl(l) if l.action() == LOOP_RESUME => Some(inner),
        _ => None,
    }
}

/// FNV-1a of a stored effect id (the kiosk effects are kept as these).
pub fn id_hash(id: &[u8]) -> u32 {
    let mut h = 2_166_136_261u32;
    for &b in id {
        h = (h ^ u32::from(b)).wrapping_mul(16_777_619);
    }
    h
}

/// The persisted configuration (/lfs/kiosk.cfg, [`encode`]).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Config {
    pub enabled: bool,
    pub timeout_s: u32,
    /// An attract snapshot is stored (/lfs/kiosk_fx.pb + kiosk_un.pb).
    pub has_attract: bool,
    pub brightness: f32,
    pub secret: [u8; MAX_SECRET],
    pub secret_len: u8,
    pub name: [u8; MAX_NAME],
    pub name_len: u8,
    // -- v2 (kiosk_pass, D-715..D-720) --
    /// The guest pass; `pass_gen` 0 = none made yet.
    pub pass: [u8; PASS_LEN],
    pub pass_gen: u32,
    /// Play needs the pass (once one exists).
    pub pass_required: bool,
    /// The pass stops working at this UTC second (0 = never).
    pub pass_not_after_s: u32,
    /// The idle revert returns to a running loop (else the attract snapshot).
    pub loop_on_idle: bool,
    /// D-720: visitors control the mesh group (and this lamp plays a visitor's relayed look).
    pub visitor_mesh: bool,
    /// The group they control (0 = every member).
    pub visitor_mesh_group: u8,
    /// D-718: the owner allows visitors AI authoring (the app enforces it).
    pub visitor_ai: bool,
    /// The power rhythm may turn the kiosk off (power_rhythm_core.h).
    pub power_unlock: bool,
    /// The kiosk effects ([`id_hash`] of each stored effect id); none = every stored effect.
    pub effects: [u32; MAX_KIOSK_EFFECTS],
    pub n_effects: u8,
}

pub const DEFAULT_CONFIG: Config = Config {
    enabled: false,
    timeout_s: DEFAULT_TIMEOUT_S,
    has_attract: false,
    brightness: 1.0,
    secret: [0; MAX_SECRET],
    secret_len: 0,
    name: [0; MAX_NAME],
    name_len: 0,
    pass: [0; PASS_LEN],
    pass_gen: 0,
    pass_required: true,
    pass_not_after_s: 0,
    loop_on_idle: true,
    visitor_mesh: true,
    visitor_mesh_group: 0,
    visitor_ai: true,
    power_unlock: true,
    effects: [0; MAX_KIOSK_EFFECTS],
    n_effects: 0,
};

impl Config {
    pub fn secret(&self) -> &[u8] {
        &self.secret[..self.secret_len as usize]
    }
    pub fn name(&self) -> &[u8] {
        &self.name[..self.name_len as usize]
    }
    /// Play needs a visitor hello: required, and a pass exists.
    pub fn pass_needed(&self) -> bool {
        self.pass_required && self.pass_gen != 0
    }
    pub fn effects(&self) -> &[u32] {
        &self.effects[..(self.n_effects as usize).min(MAX_KIOSK_EFFECTS)]
    }
    /// Whether stored effect `id` is one visitors may play.
    pub fn allows(&self, id: &[u8]) -> bool {
        self.n_effects == 0 || self.effects().contains(&id_hash(id))
    }
}

/// The record v1: "KIOS", version, flags (bit0 enabled, bit1 has_attract), timeout
/// u32 LE, brightness f32 LE, secret_len + 32 B, name_len + 64 B. v2 appends: pass 16 B,
/// pass gen u32 LE, pass not-after u32 LE, flags2 (bit0 pass required, bit1 loop on idle,
/// bit2 visitor mesh, bit3 visitor AI, bit4 the power rhythm does NOT turn the kiosk off: set
/// for "no", so a record of older firmware reads as the default), visitor group, effect count, 8 x id hash u32 LE,
/// one spare byte.
pub const RECORD_LEN_V1: usize = 4 + 1 + 1 + 4 + 4 + 1 + MAX_SECRET + 1 + MAX_NAME;
pub const RECORD_LEN: usize = RECORD_LEN_V1 + PASS_LEN + 4 + 4 + 1 + 1 + 1 + 4 * MAX_KIOSK_EFFECTS + 1;
pub const RECORD_VERSION: u8 = 2;
const MAGIC: &[u8; 4] = b"KIOS";

pub fn encode(c: &Config) -> [u8; RECORD_LEN] {
    let mut r = [0u8; RECORD_LEN];
    r[..4].copy_from_slice(MAGIC);
    r[4] = RECORD_VERSION;
    r[5] = c.enabled as u8 | (c.has_attract as u8) << 1;
    r[6..10].copy_from_slice(&c.timeout_s.to_le_bytes());
    r[10..14].copy_from_slice(&c.brightness.to_le_bytes());
    r[14] = c.secret_len;
    r[15..15 + MAX_SECRET].copy_from_slice(&c.secret);
    r[15 + MAX_SECRET] = c.name_len;
    r[16 + MAX_SECRET..RECORD_LEN_V1].copy_from_slice(&c.name);
    let mut o = RECORD_LEN_V1;
    r[o..o + PASS_LEN].copy_from_slice(&c.pass);
    o += PASS_LEN;
    r[o..o + 4].copy_from_slice(&c.pass_gen.to_le_bytes());
    r[o + 4..o + 8].copy_from_slice(&c.pass_not_after_s.to_le_bytes());
    o += 8;
    r[o] = c.pass_required as u8
        | (c.loop_on_idle as u8) << 1
        | (c.visitor_mesh as u8) << 2
        | (c.visitor_ai as u8) << 3
        | (!c.power_unlock as u8) << 4;
    r[o + 1] = c.visitor_mesh_group;
    r[o + 2] = c.n_effects.min(MAX_KIOSK_EFFECTS as u8);
    o += 3;
    for (i, h) in c.effects.iter().enumerate() {
        r[o + 4 * i..o + 4 * i + 4].copy_from_slice(&h.to_le_bytes());
    }
    r
}

/// A v2 record, or a v1 one (the kiosk v2 fields take their defaults).
pub fn decode(r: &[u8]) -> Option<Config> {
    let v1 = r.len() == RECORD_LEN_V1 && r.get(4) == Some(&1);
    let v2 = r.len() == RECORD_LEN && r.get(4) == Some(&RECORD_VERSION);
    if !(v1 || v2) || &r[..4] != MAGIC {
        return None;
    }
    let mut c = DEFAULT_CONFIG;
    c.enabled = r[5] & 1 != 0;
    c.has_attract = r[5] & 2 != 0;
    c.timeout_s = u32::from_le_bytes([r[6], r[7], r[8], r[9]]).clamp(MIN_TIMEOUT_S, MAX_TIMEOUT_S);
    let b = f32::from_le_bytes([r[10], r[11], r[12], r[13]]);
    c.brightness = if b.is_finite() { b.clamp(0.0, 1.0) } else { 1.0 };
    c.secret_len = r[14].min(MAX_SECRET as u8);
    c.secret.copy_from_slice(&r[15..15 + MAX_SECRET]);
    c.name_len = r[15 + MAX_SECRET].min(MAX_NAME as u8);
    c.name.copy_from_slice(&r[16 + MAX_SECRET..RECORD_LEN_V1]);
    if v2 {
        let u = |o: usize| u32::from_le_bytes([r[o], r[o + 1], r[o + 2], r[o + 3]]);
        let mut o = RECORD_LEN_V1;
        c.pass.copy_from_slice(&r[o..o + PASS_LEN]);
        o += PASS_LEN;
        c.pass_gen = u(o);
        c.pass_not_after_s = u(o + 4);
        o += 8;
        let f = r[o];
        c.pass_required = f & 1 != 0;
        c.loop_on_idle = f & 2 != 0;
        c.visitor_mesh = f & 4 != 0;
        c.visitor_ai = f & 8 != 0;
        c.power_unlock = f & 16 == 0;
        c.visitor_mesh_group = r[o + 1];
        c.n_effects = r[o + 2].min(MAX_KIOSK_EFFECTS as u8);
        o += 3;
        for i in 0..MAX_KIOSK_EFFECTS {
            c.effects[i] = u(o + 4 * i);
        }
    }
    // An enabled kiosk without a secret could never be unlocked over the air; the
    // console still could, but keep the invariant the setter enforces.
    if c.secret_len == 0 {
        c.enabled = false;
    }
    Some(c)
}

/// Constant-time secret compare (no early exit on the first differing byte).
pub fn secret_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// Seconds until the revert, for a kiosk whose last visitor activity was at
/// `last_ms` (`dirty`: visitor changes since the attract show). 0 while the
/// attract show runs; the full timeout while the owner holds it unlocked.
pub fn remaining_s(c: &Config, dirty: bool, held: bool, last_ms: u32, now_ms: u32) -> u32 {
    if !c.enabled || !dirty {
        return 0;
    }
    if held {
        return c.timeout_s;
    }
    let elapsed = now_ms.wrapping_sub(last_ms);
    let total = c.timeout_s.saturating_mul(1000);
    total.saturating_sub(elapsed).div_ceil(1000)
}

/// When the return to the show is due (pure): ms of idleness it waits for. A visitor still
/// connected holds it (D-719's takeover and BLE supervision bound that; the backstop is
/// [`BACKSTOP_FACTOR`] timeouts); a member that played a relayed visitor's look waits
/// [`MESH_GRACE_MS`] longer for the gateway's return, so the group fades back together.
pub fn revert_after_ms(c: &Config, visitor_connected: bool, mesh_held: bool) -> u32 {
    let t = c.timeout_s.saturating_mul(1000);
    if visitor_connected {
        t.saturating_mul(BACKSTOP_FACTOR)
    } else if mesh_held {
        t.saturating_add(MESH_GRACE_MS)
    } else {
        t
    }
}

// -- live state --------------------------------------------------------------

static mut CFG: Config = DEFAULT_CONFIG;
/// Bumped by every config change: the firmware persists the record when it moves.
static mut CFG_GEN: u32 = 0;
/// The firmware owes a capture of the attract frames (written before the record).
static mut CAPTURE_PENDING: bool = false;
static mut UNLOCKED: [bool; N_SRC] = [false; N_SRC];
static mut CONNECTED: [bool; N_SRC] = [false; N_SRC];
/// This connection presented the current guest pass (until it drops).
static mut VISITOR_OK: [bool; N_SRC] = [false; N_SRC];
/// This connection played (a visitor is here): it holds the return to the show.
static mut PLAYED: [bool; N_SRC] = [false; N_SRC];
/// Its last Play op (or when it connected): the D-719 takeover clock.
static mut LAST_PLAY_MS: [u32; N_SRC] = [0; N_SRC];
/// The takeover disconnect was asked for this BLE connection.
static mut DROP_ASKED: bool = false;
/// Visitor changes since the attract show (boot / revert / capture).
static mut DIRTY: bool = false;
static mut LAST_ACTIVITY_MS: u32 = 0;
/// The output brightness the show had when the first visitor change came: restored on the
/// return (a visitor's brightness never outlives them). Negative = unknown.
static mut SHOW_BRIGHTNESS: f32 = -1.0;
/// A relayed visitor's play reached this member (it waits for the gateway's return).
static mut MESH_HELD: bool = false;
/// This lamp relayed a visitor's play to its group since the last return (the gateway
/// relays the return too).
static mut VISITOR_RELAYED: bool = false;
/// The visitor asked to go back to the show, at device ms (an apply_at's frame, or now).
static mut REVERT_REQ: Option<i64> = None;
/// The return is under way since this device ms: unload the scratch decks once faded.
static mut WIPE_SINCE: Option<u32> = None;
/// A visitor's own effect is on deck A / B (never in the store, never persisted).
static mut SCRATCH: [bool; 2] = [false; 2];
/// The next deck load is a visitor's own effect (set per handled frame, taken by the load).
static mut LOADING_SCRATCH: bool = false;
/// The last kiosk_effect_mask worked out (a reply reads the store headers; pushes reuse it).
static mut MASK_CACHE: u32 = 0;
/// A status push owed to every connection (the event), 0 = none.
static mut PUSH_EVENT: u8 = EVENT_NONE;
/// The source of the message being handled (set by the gate).
static mut CUR_SRC: u8 = SRC_INTERNAL;
/// The message being handled came in on a LOCKED connection (no persistence).
static mut MSG_LOCKED: bool = false;
static mut LOCKOUT_UNTIL_MS: Option<u32> = None;
static mut PASS_LOCKOUT_UNTIL_MS: Option<u32> = None;
/// The firmware's entropy (esp_fill_random): the guest pass.
static mut RNG: Option<unsafe extern "C" fn(*mut u8, usize)> = None;

/// Whether the message being handled came in on a locked kiosk connection (a
/// visitor): set_wall_clock then only fills in an unset clock (clock_ffi.rs).
pub(crate) unsafe fn msg_locked() -> bool {
    MSG_LOCKED
}

/// The connection the message being handled came in on (SRC_*).
pub(crate) unsafe fn current_src() -> u8 {
    CUR_SRC
}

unsafe fn any_unlocked() -> bool {
    (*addr_of!(UNLOCKED)).iter().any(|&u| u)
}

unsafe fn cfg_changed() {
    CFG_GEN = CFG_GEN.wrapping_add(1);
}

unsafe fn note_activity(now_ms: u32) {
    LAST_ACTIVITY_MS = now_ms;
    if !DIRTY {
        DIRTY = true;
        SHOW_BRIGHTNESS = player().output_brightness();
        PUSH_EVENT = EVENT_ACTIVITY;
    }
}

/// A visitor (a phone that played) is connected now.
unsafe fn visitor_connected() -> bool {
    let (c, p) = (&*addr_of!(CONNECTED), &*addr_of!(PLAYED));
    PHONE_SRCS.iter().any(|&s| c[s as usize] && p[s as usize])
}

fn write_error(out: *mut u8, cap: usize, code: &str, message: &str) -> i32 {
    unsafe {
        write_arm(out, cap, SRV_ERROR, |w| {
            w.bytes(1, code.as_bytes());
            w.bytes(2, message.as_bytes());
        })
    }
}

/// kiosk_effect_mask: bit i = the i-th entry of `list_stored_effects` (the occupied store
/// slots in order, empty ones skipped) is a kiosk effect; 0 = every stored effect. Reads
/// the store's headers (main.cpp prefetches them for the kiosk arms).
unsafe fn effect_mask(c: &Config) -> u32 {
    if c.n_effects == 0 {
        return 0;
    }
    let mut m = 0u32;
    let mut pos = 0u32;
    for n in 0..super::effect_store::MAX_STORED {
        let Some(h) = super::effect_store::slot_id_hash(n) else { continue };
        if pos < 32 && c.effects().contains(&h) {
            m |= 1 << pos;
        }
        pos += 1;
    }
    MASK_CACHE = m;
    m
}

/// KioskStatus for source `src` into `out` (ServerMessage.kiosk_status). `reply`: the
/// answer to that connection's own request (the pass goes to an owner's reply only, and
/// the effect mask is worked out fresh; a push reuses the last one). `owner`: this reply goes
/// to the owner even though the connection is not unlocked (the set_kiosk_config that turned
/// the kiosk on, sent while it was off), so it carries the pass.
unsafe fn write_status_for(src: u8, now_ms: u32, event: u8, reply: bool, owner: bool, out: *mut u8, cap: usize) -> i32 {
    let c = *addr_of!(CFG);
    let unlocked = (*addr_of!(UNLOCKED)).get(src as usize).copied().unwrap_or(false);
    let visitor_ok = (*addr_of!(VISITOR_OK)).get(src as usize).copied().unwrap_or(false);
    let rem = remaining_s(&c, DIRTY, any_unlocked(), LAST_ACTIVITY_MS, now_ms);
    let attract_active = c.enabled && !DIRTY;
    let mask = if reply { effect_mask(&c) } else { MASK_CACHE };
    let scratch = (*addr_of!(SCRATCH)).iter().any(|&s| s);
    write_arm(out, cap, SRV_KIOSK_STATUS, |w: &mut PbOut| {
        let b = |w: &mut PbOut, f: u32, v: bool| {
            if v {
                w.uint(f, 1)
            }
        };
        b(w, 1, c.enabled);
        w.uint(2, c.timeout_s as u64);
        if rem != 0 {
            w.uint(3, rem as u64);
        }
        b(w, 4, attract_active);
        b(w, 5, c.has_attract);
        if c.name_len > 0 {
            w.bytes(6, c.name());
        }
        if c.has_attract {
            w.fixed32(7, c.brightness.to_bits());
        }
        b(w, 8, unlocked);
        b(w, 9, c.secret_len > 0);
        if event != EVENT_NONE {
            w.uint(10, event as u64);
        }
        b(w, 11, c.pass_needed());
        if c.pass_gen != 0 {
            w.uint(12, c.pass_gen as u64);
        }
        b(w, 13, visitor_ok);
        if mask != 0 {
            w.uint(14, mask as u64);
        }
        super::loop_ffi::write_now_field(w, 15);
        b(w, 16, scratch);
        if reply && (unlocked || owner) && c.pass_gen != 0 {
            w.bytes(17, &c.pass);
        }
        b(w, 18, c.loop_on_idle);
        if c.pass_not_after_s != 0 {
            w.uint(19, c.pass_not_after_s as u64);
        }
        b(w, 20, c.visitor_mesh);
        if c.visitor_mesh_group != 0 {
            w.uint(21, c.visitor_mesh_group as u64);
        }
        b(w, 22, c.visitor_ai);
        w.uint(23, c.power_unlock as u64);
    })
}

unsafe fn write_status(src: u8, now_ms: u32, event: u8, reply: bool, out: *mut u8, cap: usize) -> i32 {
    write_status_for(src, now_ms, event, reply, false, out, cap)
}

/// The P4's bare start (#2435): what it answers. Status (hello, time_sync_ping, which apps send
/// right after the welcome, get_ota_status) and an update (ota_begin / chunk / finish / abort;
/// ota_p4.cpp decides which versions), whoever asks: the kiosk lock isn't
/// read in a bare start, and none of these change a setting.
pub fn bare_start_allows(arm: u32) -> bool {
    matches!(arm, 1 | 2 | 70 | 71 | 72 | 73 | 74)
}

/// The bare start's gate (main.cpp, ahead of the kiosk gate): 0 to let it through, or the
/// length of the `bare_start` refusal written to `out`.
///
/// # Safety
/// `data` readable for `len`; `out` writable for `cap`. Loop task.
#[no_mangle]
pub unsafe extern "C" fn lm_bare_start_gate(data: *const u8, len: usize, out: *mut u8, cap: usize) -> i32 {
    if data.is_null() || out.is_null() {
        return -1;
    }
    let frame = core::slice::from_raw_parts(data, len);
    if one_arm(frame).is_some_and(bare_start_allows) {
        return 0;
    }
    write_error(out, cap, "bare_start", "this lamp couldn't start normally and only takes an update now")
}

/// The gate: every network message, before ANY handler (OTA and sharded uploads
/// included). `src` is the connection it came in on (SRC_WSS / SRC_BLE, or
/// [`SRC_MESH_VISITOR`] for a visitor's play relayed over the mesh). Returns 0 to let it
/// through, or the length of the refusal (`kiosk_locked`, `kiosk_pass_required`,
/// `kiosk_not_allowed`) written to `out` (the transport sends it instead of handling the
/// message), or a negative number: refused, no reply in `out`
/// (kiosk_gate.h). A frame that isn't exactly one arm is `bad_message` on any lamp, kiosk or
/// not (one_arm.rs).
///
/// # Safety
/// `data` readable for `len`; `out` writable for `cap`. Loop task.
#[no_mangle]
pub unsafe extern "C" fn lm_kiosk_gate(
    src: u8,
    data: *const u8,
    len: usize,
    now_ms: u32,
    out: *mut u8,
    cap: usize,
) -> i32 {
    CUR_SRC = src;
    MSG_LOCKED = false;
    let c = *addr_of!(CFG);
    let refuse = |code: &str, msg: &str| if out.is_null() { -1 } else { write_error(out, cap, code, msg) };
    if data.is_null() || len == 0 {
        return 0; // nothing in it: the handlers answer
    }
    let frame = core::slice::from_raw_parts(data, len);
    let Some(arm) = one_arm(frame) else {
        MSG_LOCKED = c.enabled;
        return refuse("bad_message", "not one message");
    };
    if src == SRC_MESH_VISITOR {
        // A visitor's play relayed by the gateway lamp (D-720): only into a kiosk that lets
        // its group's visitors play here, and only the visitor scope.
        MSG_LOCKED = true;
        let play = classify(arm, frame) == Class::Play;
        if !c.enabled || !c.visitor_mesh || !play {
            return refuse("kiosk_locked", "this lamp does not take a kiosk visitor's play");
        }
        if !c.visitor_ai && visitor_own_effect(arm, frame) {
            return refuse("kiosk_not_allowed", OWN_OFF);
        }
        note_activity(now_ms);
        MESH_HELD = true;
        return 0;
    }
    if !c.enabled {
        return 0;
    }
    let i = src as usize;
    let unlocked = (*addr_of!(UNLOCKED)).get(i).copied().unwrap_or(false);
    let mut class = classify(arm, frame);
    // A visitor's mesh_send (D-720): play for the whole group, in the visitor scope.
    let mesh_play = arm == ARM_MESH_SEND && !unlocked && visitor_mesh_inner(frame).is_some();
    if mesh_play {
        if !c.visitor_mesh {
            return refuse("kiosk_locked", "this kiosk keeps visitors to this lamp (visitor_mesh off)");
        }
        class = Class::Play;
    }
    if class == Class::Play {
        // The owner's changes too: what shows is no longer the captured snapshot.
        note_activity(now_ms);
    }
    if unlocked {
        return 0;
    }
    MSG_LOCKED = true;
    match class {
        Class::Read => 0,
        Class::Play => {
            if c.pass_needed() && !(*addr_of!(VISITOR_OK)).get(i).copied().unwrap_or(false) {
                return refuse("kiosk_pass_required", "scan the QR code at the installation to play");
            }
            let stored = match client_arm(frame) {
                Some(CArm::LoadStoredEffect(m)) => Some(m.effect_id()),
                Some(CArm::MeshSend(m)) => match client_arm(m.inner()) {
                    Some(CArm::LoadStoredEffect(l)) => Some(l.effect_id()),
                    _ => None,
                },
                _ => None,
            };
            if !c.visitor_ai && visitor_own_effect(arm, frame) {
                return refuse("kiosk_not_allowed", OWN_OFF);
            }
            if stored.is_some_and(|id| !c.allows(id.as_bytes())) {
                return refuse("kiosk_not_allowed", "that effect is not one of this kiosk's effects");
            }
            if let Some(p) = (*addr_of_mut!(PLAYED)).get_mut(i) {
                *p = true;
                (*addr_of_mut!(LAST_PLAY_MS))[i] = now_ms;
            }
            if mesh_play {
                VISITOR_RELAYED = true;
            }
            0
        }
        Class::Refuse => refuse("kiosk_locked", "not available while the kiosk is locked (owner: kiosk_unlock)"),
    }
}

/// A frame the player core is about to handle (lm_player_handle, a stored-effect load):
/// whether the next deck load is a visitor's own effect (scratch), and a visitor's "Back to
/// the show" (loop_control{resume}, its apply_at's frame on the gateway and every member).
///
/// # Safety
/// Loop task, under the player mutex.
#[inline(never)]
pub(crate) unsafe fn note_frame(frame: &[u8], now_ms: i64) {
    if super::REPLAYING {
        LOADING_SCRATCH = false;
        return;
    }
    let visitor = MSG_LOCKED && (*addr_of!(CFG)).enabled;
    LOADING_SCRATCH = false;
    match client_arm(frame) {
        Some(CArm::SubmitEffect(m)) => LOADING_SCRATCH = visitor && !m.store(),
        Some(CArm::LoopControl(m)) if visitor && m.action() == LOOP_RESUME => {
            let due = super::apply_due(m.apply_at_ms(), player().time_base_ms(), now_ms).unwrap_or(now_ms);
            REVERT_REQ = Some(due.max(now_ms));
        }
        _ => {}
    }
}

/// The message being handled is a kiosk visitor's (a deck load it holds or stages for later
/// is the visitor's own effect).
pub(crate) unsafe fn visitor_load() -> bool {
    MSG_LOCKED && (*addr_of!(CFG)).enabled && !super::REPLAYING
}

/// A held / staged load applies now (ffi.rs): whether it is a visitor's own effect.
pub(crate) unsafe fn set_loading_scratch(v: bool) {
    LOADING_SCRATCH = v;
}

/// A deck load starts (ffi.rs fx_load): whether it is a visitor's own effect (taken, so a
/// load that does not come from a handled frame, a loop's or a schedule's, never is).
pub(crate) unsafe fn take_loading_scratch() -> bool {
    core::mem::take(&mut *addr_of_mut!(LOADING_SCRATCH))
}

/// Whether deck `d` holds a kiosk visitor's own effect (unloaded on the return to the show).
pub(crate) unsafe fn deck_scratch(d: usize) -> bool {
    (*addr_of!(SCRATCH)).get(d).copied().unwrap_or(false)
}

/// A deck load succeeded (ffi.rs fx_load): deck `d` holds a visitor's own effect or not.
pub(crate) unsafe fn note_load(d: usize, scratch: bool) {
    if let Some(f) = (*addr_of_mut!(SCRATCH)).get_mut(d) {
        *f = scratch;
    }
}

/// Whether the message just gated came in on a locked connection: the firmware
/// persists nothing for it (RAM-only visitor effects / uniforms).
///
/// # Safety
/// Loop task.
#[no_mangle]
pub unsafe extern "C" fn lm_kiosk_msg_locked() -> bool {
    MSG_LOCKED
}

/// A message the mesh relays for the gateway's admin session (not a visitor's): handled as
/// before the kiosk, ungated and persisted as its sender asked.
///
/// # Safety
/// Loop task.
#[no_mangle]
pub unsafe extern "C" fn lm_kiosk_internal() {
    CUR_SRC = SRC_INTERNAL;
    MSG_LOCKED = false;
}

/// The kiosk is enabled (Improv provisioning is refused while it is).
///
/// # Safety
/// Loop task.
#[no_mangle]
pub unsafe extern "C" fn lm_kiosk_enabled() -> bool {
    (*addr_of!(CFG)).enabled
}

/// The firmware's entropy source (esp_fill_random), for the guest pass.
///
/// # Safety
/// `f` valid for the process lifetime. Before the loop starts.
#[no_mangle]
pub unsafe extern "C" fn lm_kiosk_set_rng(f: Option<unsafe extern "C" fn(*mut u8, usize)>) {
    RNG = f;
}

/// BLE advertisement flags (the scan response's kiosk marker, docs/design/kiosk-mode.md):
/// 0 = no kiosk (no marker); else bit0 kiosk on, bit1 the QR's pass is required, bit2 a
/// visitor is connected (busy), bit3 visitors control the mesh group.
///
/// # Safety
/// Loop task.
#[no_mangle]
pub unsafe extern "C" fn lm_kiosk_adv_flags() -> u8 {
    let c = *addr_of!(CFG);
    if !c.enabled {
        return 0;
    }
    1 | (c.pass_needed() as u8) << 1 | (visitor_connected() as u8) << 2 | (c.visitor_mesh as u8) << 3
}

/// D-720 on the gateway lamp: the mesh group a visitor's mesh_send goes to (0 = every
/// member), -1 when the message is no visitor's, -2 when a visitor may not relay (no valid pass,
/// visitor_mesh off): mesh_gw.rs refuses that one.
///
/// # Safety
/// Loop task (after the gate).
#[no_mangle]
pub unsafe extern "C" fn lm_kiosk_visitor_group() -> i32 {
    let c = *addr_of!(CFG);
    let i = CUR_SRC as usize;
    let unlocked = (*addr_of!(UNLOCKED)).get(i).copied().unwrap_or(false);
    let ok = (*addr_of!(VISITOR_OK)).get(i).copied().unwrap_or(false) || !c.pass_needed();
    if !c.enabled || unlocked || !MSG_LOCKED {
        return -1;
    }
    if !c.visitor_mesh || !ok {
        return -2;
    }
    i32::from(c.visitor_mesh_group)
}

/// The group the return to the show goes to after a visitor played it from this lamp
/// (`ns_mesh_visitor_return`), -1 when visitors keep to this lamp.
///
/// # Safety
/// Loop task.
#[no_mangle]
pub unsafe extern "C" fn lm_kiosk_return_group() -> i32 {
    let c = *addr_of!(CFG);
    if c.enabled && c.visitor_mesh {
        i32::from(c.visitor_mesh_group)
    } else {
        -1
    }
}

/// D-720 on a member: its kiosk takes a visitor's play relayed over the mesh (mesh_gw.rs,
/// mesh_blob.rs, before queueing it).
///
/// # Safety
/// Loop task.
#[no_mangle]
pub unsafe extern "C" fn lm_kiosk_mesh_visitor_ok() -> bool {
    let c = *addr_of!(CFG);
    c.enabled && c.visitor_mesh
}

/// The relayed frame the mesh hands out next is (not) a visitor's play: main.cpp's member
/// dispatch gates it as [`SRC_MESH_VISITOR`] ([`lm_kiosk_take_mesh_visitor`]).
static mut MESH_VISITOR_NEXT: bool = false;

/// # Safety
/// Loop task.
#[no_mangle]
pub unsafe extern "C" fn lm_kiosk_set_mesh_visitor(v: bool) {
    MESH_VISITOR_NEXT = v;
}

/// Read + clear [`lm_kiosk_set_mesh_visitor`]'s flag (main.cpp, per relayed frame).
///
/// # Safety
/// Loop task.
#[no_mangle]
pub unsafe extern "C" fn lm_kiosk_take_mesh_visitor() -> bool {
    core::mem::take(&mut *addr_of_mut!(MESH_VISITOR_NEXT))
}

pub(crate) unsafe fn handle_get(now_ms: u32, out: *mut u8, cap: usize) -> i32 {
    write_status(CUR_SRC, now_ms, EVENT_NONE, true, out, cap)
}

pub(crate) unsafe fn handle_unlock(frame: &[u8], now_ms: u32, out: *mut u8, cap: usize) -> i32 {
    let Some(CArm::KioskUnlock(m)) = client_arm(frame) else {
        return write_error(out, cap, "kiosk_bad_secret", "kiosk_unlock is malformed");
    };
    if let Some(until) = LOCKOUT_UNTIL_MS {
        if (until.wrapping_sub(now_ms) as i32) > 0 {
            return write_error(out, cap, "kiosk_bad_secret", "too many attempts; try again in a moment");
        }
        LOCKOUT_UNTIL_MS = None;
    }
    let c = *addr_of!(CFG);
    if c.secret_len == 0 || !secret_eq(m.secret().as_bytes(), c.secret()) {
        LOCKOUT_UNTIL_MS = Some(now_ms.wrapping_add(UNLOCK_LOCKOUT_MS));
        return write_error(out, cap, "kiosk_bad_secret", "wrong owner secret");
    }
    if let Some(u) = (*addr_of_mut!(UNLOCKED)).get_mut(CUR_SRC as usize) {
        *u = true;
    }
    write_status(CUR_SRC, now_ms, EVENT_NONE, true, out, cap)
}

/// kiosk_visitor_hello (D-715): this connection is a visitor with the current pass until it
/// drops. A wrong pass (or generation) is rate limited as the owner unlock is.
pub(crate) unsafe fn handle_visitor_hello(frame: &[u8], now_ms: u32, out: *mut u8, cap: usize) -> i32 {
    let Some(CArm::KioskVisitorHello(m)) = client_arm(frame) else {
        return write_error(out, cap, "kiosk_bad_pass", "kiosk_visitor_hello is malformed");
    };
    if let Some(until) = PASS_LOCKOUT_UNTIL_MS {
        if (until.wrapping_sub(now_ms) as i32) > 0 {
            return write_error(out, cap, "kiosk_bad_pass", "too many attempts; try again in a moment");
        }
        PASS_LOCKOUT_UNTIL_MS = None;
    }
    let c = *addr_of!(CFG);
    let gen_ok = m.gen() == 0 || m.gen() == c.pass_gen;
    if c.pass_gen == 0 || !gen_ok || !secret_eq(m.pass(), &c.pass) {
        PASS_LOCKOUT_UNTIL_MS = Some(now_ms.wrapping_add(UNLOCK_LOCKOUT_MS));
        return write_error(out, cap, "kiosk_bad_pass", "this QR code is no longer valid; scan the one at the installation");
    }
    if c.pass_not_after_s != 0 {
        // Expiry needs a valid clock; without one the pass stands (rotation is the real
        // revocation), as docs/design/kiosk-mode.md says.
        if let Some((utc_us, _)) = super::clock_ffi::wall_now() {
            if utc_us.div_euclid(1_000_000) > i64::from(c.pass_not_after_s) {
                return write_error(out, cap, "kiosk_pass_expired", "this QR code has expired");
            }
        }
    }
    if let Some(v) = (*addr_of_mut!(VISITOR_OK)).get_mut(CUR_SRC as usize) {
        *v = true;
    }
    write_status(CUR_SRC, now_ms, EVENT_NONE, true, out, cap)
}

/// A requested config change: `None` keeps the current value.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Request<'a> {
    pub enabled: Option<bool>,
    pub timeout_s: Option<u32>,
    pub capture: bool,
    pub secret: Option<&'a [u8]>,
    /// A new pass: `rotate_guest_pass` (random bytes the caller drew) or `guest_pass`.
    pub pass: Option<&'a [u8]>,
    pub pass_required: Option<bool>,
    pub pass_not_after_s: Option<u32>,
    pub loop_on_idle: Option<bool>,
    pub visitor_mesh: Option<bool>,
    pub visitor_mesh_group: Option<u32>,
    pub visitor_ai: Option<bool>,
    pub power_unlock: Option<bool>,
}

/// Apply `req` to `cur` (pure). `effect_loaded`: deck A holds an effect to capture.
/// Returns the new config and whether to capture the attract snapshot now, or the
/// error code.
pub fn apply(cur: &Config, req: &Request, effect_loaded: bool) -> Result<(Config, bool), &'static str> {
    let mut c = *cur;
    if let Some(s) = req.secret {
        if s.is_empty() || s.len() > MAX_SECRET {
            return Err("kiosk_bad_config");
        }
        c.secret = [0; MAX_SECRET];
        c.secret[..s.len()].copy_from_slice(s);
        c.secret_len = s.len() as u8;
    }
    if let Some(t) = req.timeout_s {
        c.timeout_s = t.clamp(MIN_TIMEOUT_S, MAX_TIMEOUT_S);
    }
    if let Some(p) = req.pass {
        if p.len() != PASS_LEN || p.iter().all(|&b| b == 0) {
            return Err("kiosk_bad_config");
        }
        c.pass.copy_from_slice(p);
        // Never 0 (no pass): old QR codes carry the old generation.
        c.pass_gen = c.pass_gen.wrapping_add(1).max(1);
    }
    if let Some(v) = req.pass_required {
        c.pass_required = v;
    }
    if let Some(v) = req.pass_not_after_s {
        c.pass_not_after_s = v;
    }
    if let Some(v) = req.loop_on_idle {
        c.loop_on_idle = v;
    }
    if let Some(v) = req.visitor_mesh {
        c.visitor_mesh = v;
    }
    if let Some(g) = req.visitor_mesh_group {
        c.visitor_mesh_group = u8::try_from(g).map_err(|_| "kiosk_bad_config")?;
    }
    if let Some(v) = req.visitor_ai {
        c.visitor_ai = v;
    }
    if let Some(v) = req.power_unlock {
        c.power_unlock = v;
    }
    if let Some(e) = req.enabled {
        c.enabled = e;
    }
    if c.enabled && c.secret_len == 0 {
        return Err("kiosk_secret_required");
    }
    let capture = req.capture || (c.enabled && !c.has_attract);
    if capture && !effect_loaded {
        return Err("kiosk_no_effect");
    }
    Ok((c, capture))
}

pub(crate) unsafe fn handle_set_config(frame: &[u8], now_ms: u32, out: *mut u8, cap: usize) -> i32 {
    let c = *addr_of!(CFG);
    // The gate refuses this on a locked connection; internal callers too.
    if c.enabled && !(*addr_of!(UNLOCKED)).get(CUR_SRC as usize).copied().unwrap_or(false) {
        return write_error(out, cap, "kiosk_locked", "unlock the kiosk first (kiosk_unlock)");
    }
    let Some(CArm::SetKioskConfig(m)) = client_arm(frame) else {
        return write_error(out, cap, "kiosk_bad_config", "set_kiosk_config is malformed");
    };
    let mut fresh = [0u8; PASS_LEN];
    let pass = match (m.guest_pass(), m.rotate_guest_pass()) {
        (Some(p), _) => Some(p),
        (None, true) => {
            let Some(rng) = *addr_of!(RNG) else {
                return write_error(out, cap, "kiosk_bad_config", "this player has no entropy source for a guest pass");
            };
            rng(fresh.as_mut_ptr(), PASS_LEN);
            Some(&fresh[..])
        }
        (None, false) => None,
    };
    let req = Request {
        enabled: m.enabled(),
        timeout_s: m.idle_timeout_s(),
        capture: m.capture_attract_from_current(),
        secret: m.owner_secret().map(|s| s.as_bytes()),
        pass,
        pass_required: m.guest_pass_required(),
        pass_not_after_s: m.guest_pass_not_after_s(),
        loop_on_idle: m.loop_on_idle(),
        visitor_mesh: m.visitor_mesh(),
        visitor_mesh_group: m.visitor_mesh_group(),
        visitor_ai: m.visitor_ai(),
        power_unlock: m.power_unlock(),
    };
    let effect_loaded = (*capture_deck().0).loaded();
    let (mut next, capture) = match apply(&c, &req, effect_loaded) {
        Ok(v) => v,
        Err(code) => {
            let msg = match code {
                "kiosk_secret_required" => "set an owner_secret before enabling the kiosk",
                "kiosk_no_effect" => "load an effect on deck A to capture as the attract show",
                _ => "owner_secret must be 1..32 bytes, guest_pass 16 bytes, visitor_mesh_group 0..255",
            };
            return write_error(out, cap, code, msg);
        }
    };
    if let Some(set) = m.kiosk_effects() {
        let mut n = 0usize;
        let mut hashes = [0u32; MAX_KIOSK_EFFECTS];
        for id in set.effect_ids() {
            if n == MAX_KIOSK_EFFECTS {
                return write_error(out, cap, "kiosk_bad_config", "at most 8 kiosk effects");
            }
            hashes[n] = id_hash(id.as_bytes());
            n += 1;
        }
        next.effects = hashes;
        next.n_effects = n as u8;
    }
    if next.pass_gen != c.pass_gen {
        // Visitors on the old pass keep this connection; a new hello needs the new pass.
        *addr_of_mut!(VISITOR_OK) = [false; N_SRC];
    }
    if capture {
        let a = &*capture_deck().0;
        let n = a.id_len.min(MAX_NAME);
        next.name = [0; MAX_NAME];
        next.name[..n].copy_from_slice(&a.id[..n]);
        next.name_len = n as u8;
        next.brightness = player().output_brightness();
        next.has_attract = true;
        CAPTURE_PENDING = true;
        // What shows now IS the attract show.
        DIRTY = false;
        *addr_of_mut!(SCRATCH) = [false; 2];
    } else if next.enabled && !c.enabled {
        // Enabled over an older snapshot: the current show reverts after a timeout.
        DIRTY = true;
        SHOW_BRIGHTNESS = -1.0;
    }
    LAST_ACTIVITY_MS = now_ms;
    if next != c || capture {
        CFG = next;
        cfg_changed();
        PUSH_EVENT = EVENT_CONFIG;
    }
    // Set up while the kiosk was off: the owner's (the QR needs the pass).
    write_status_for(CUR_SRC, now_ms, EVENT_NONE, true, !c.enabled, out, cap)
}

/// Boot: the record persisted in /lfs/kiosk.cfg (`rec`/`len`, v1 or v2; anything else
/// keeps the defaults). Returns whether the device should boot into the attract show.
///
/// # Safety
/// `rec` valid for `len` (or null). Before the loop starts.
#[no_mangle]
pub unsafe extern "C" fn lm_kiosk_seed(rec: *const u8, len: usize) -> bool {
    if !rec.is_null() {
        if let Some(c) = decode(core::slice::from_raw_parts(rec, len)) {
            CFG = c;
        }
    }
    DIRTY = false;
    let c = *addr_of!(CFG);
    c.enabled && c.has_attract
}

/// The config generation: bumped by every change; the firmware persists the
/// record ([`lm_kiosk_record`]) when it moves.
///
/// # Safety
/// Loop task.
#[no_mangle]
pub unsafe extern "C" fn lm_kiosk_gen() -> u32 {
    CFG_GEN
}

/// The config record into `rec` (RECORD_LEN bytes); returns RECORD_LEN.
///
/// # Safety
/// `rec` writable for RECORD_LEN bytes.
#[no_mangle]
pub unsafe extern "C" fn lm_kiosk_record(rec: *mut u8) -> usize {
    if !rec.is_null() {
        core::ptr::copy_nonoverlapping(encode(&*addr_of!(CFG)).as_ptr(), rec, RECORD_LEN);
    }
    RECORD_LEN
}

/// Read + clear the capture request: the firmware then writes the attract frames
/// ([`lm_kiosk_encode_attract`]) BEFORE the record, so a power cut never leaves a
/// record pointing at a missing snapshot.
///
/// # Safety
/// Loop task.
#[no_mangle]
pub unsafe extern "C" fn lm_kiosk_take_capture() -> bool {
    let c = CAPTURE_PENDING;
    CAPTURE_PENDING = false;
    c
}

/// Encode an attract frame from the showing deck's CURRENT state (capture_deck) into `out`: `which` 0 =
/// the effect as a ClientMessage{submit_effect{effect_id, fxb, activate}} (the
/// .fxb as uploaded, JIT patches undone), 1 = its live uniforms as a
/// ClientMessage{set_uniforms{values}}. Returns the length, -1 with no effect on
/// deck A, -2 when it doesn't fit.
///
/// # Safety
/// `out` writable for `cap`; under the player mutex.
#[no_mangle]
pub unsafe extern "C" fn lm_kiosk_encode_attract(which: u32, out: *mut u8, cap: usize) -> i32 {
    let (a, is_a) = capture_deck();
    let a = &*a;
    if !a.loaded() || out.is_null() {
        return -1;
    }
    // The JIT patches only deck A's bytes.
    let jit_n = if is_a { FX_JIT_N } else { 0 };
    match which {
        0 => write_arm(out, cap, 21, |w| {
            if a.id_len > 0 {
                w.bytes(1, &a.id[..a.id_len]);
            }
            w.key(2, 2);
            w.varint(a.len as u64);
            let orig = &*addr_of!(FX_JIT_ORIG);
            for i in 0..a.len {
                let mut b = a.bytes[i];
                for &(at, o) in orig.iter().take(jit_n) {
                    let at = at as usize;
                    if (at..at + 3).contains(&i) {
                        b = o[i - at];
                    }
                }
                w.byte(b);
            }
            w.uint(3, 1);
        }),
        1 => {
            let Some(vm) = a.vm.as_ref() else { return -1 };
            let rules = &a.morph.rules;
            let vals = rules.pack(&vm.uniforms);
            write_arm(out, cap, 23, |w| {
                rules.unpack(&vals, |slot, v| w.value_msgs(1, slot as u32, v));
            })
        }
        _ => -1,
    }
}

/// The cut revert's runtime half (after the firmware replayed the attract frames onto deck
/// A under the player mutex): deck B parked, the crossfade back on deck A, the snapshot's
/// brightness. The boot, and the fallback when the attract show can't be faded in.
///
/// # Safety
/// Under the player mutex.
#[no_mangle]
pub unsafe extern "C" fn lm_kiosk_apply_runtime() {
    if deck_renders(DECK_B_IDX) {
        fx_set_active(DECK_B_IDX, false);
    }
    player().kiosk_restore((*addr_of!(CFG)).brightness);
}

/// Revert targets ([`lm_kiosk_revert_target`]).
pub const REVERT_NONE: u32 = 0;
pub const REVERT_LOOP: u32 = 1;
pub const REVERT_ATTRACT: u32 = 2;

/// Where the return to the show goes: the running loop's current entry (`loop_on_idle`),
/// else the attract snapshot, else nowhere (nothing to return to).
///
/// # Safety
/// Loop task.
#[no_mangle]
pub unsafe extern "C" fn lm_kiosk_revert_target() -> u32 {
    let c = *addr_of!(CFG);
    if c.loop_on_idle && super::loop_ffi::lm_loop_active() {
        REVERT_LOOP
    } else if c.has_attract {
        REVERT_ATTRACT
    } else {
        REVERT_NONE
    }
}

/// The deck the attract snapshot is captured from: the one that shows (after a return to
/// the show by a crossfade, the show may be on deck B), else deck A. (it, is deck A).
unsafe fn capture_deck() -> (*const super::DeckState, bool) {
    if showing_deck() == DECK_B_IDX {
        if let Some(b) = super::deck(DECK_B_IDX) {
            if (*b).loaded() {
                return (b as *const _, false);
            }
        }
    }
    (addr_of!(DECK_A), true)
}

/// The deck that shows now (the crossfade's side).
unsafe fn showing_deck() -> usize {
    if player().crossfade() >= 0.5 {
        DECK_B_IDX
    } else {
        DECK_A_IDX
    }
}

/// The brightness the show goes back to: what it was before the visitor, else the attract
/// snapshot's, faded over `ms` from device ms `at_ms`.
unsafe fn restore_brightness(at_ms: i64, ms: u32) {
    let c = *addr_of!(CFG);
    let to = if SHOW_BRIGHTNESS >= 0.0 {
        SHOW_BRIGHTNESS
    } else if c.has_attract {
        c.brightness
    } else {
        return;
    };
    if (player().output_brightness() - to).abs() > 1.0 / 512.0 {
        sched_ffi::start_bright_ramp(to, ms, at_ms);
    }
}

/// Back to the running loop: it fades to its entry in force (from device ms `at_ms`, the
/// frame a mesh shares), and the brightness comes back. False with no run.
///
/// # Safety
/// Loop task, under the player mutex.
#[no_mangle]
pub unsafe extern "C" fn lm_kiosk_revert_loop(at_ms: i64) -> bool {
    if !super::loop_ffi::kiosk_resume(at_ms) {
        return false;
    }
    restore_brightness(at_ms, REVERT_FADE_MS);
    true
}

/// `ClientMessage{set_uniforms}` frame `un` re-encoded for deck `d` into `out` (its body
/// plus `deck = d`, field 3): the attract uniforms onto the deck the show fades in on.
fn uniforms_for_deck(un: &[u8], d: usize, out: &mut [u8]) -> Option<usize> {
    let Some(CArm::SetUniforms(_)) = client_arm(un) else { return None };
    // key(23, LEN) is two bytes (0xba 0x01); the body follows its length varint.
    let mut o = 2usize;
    let mut blen = 0usize;
    let mut shift = 0;
    loop {
        let b = *un.get(o)?;
        o += 1;
        blen |= ((b & 0x7f) as usize) << shift;
        shift += 7;
        if b & 0x80 == 0 {
            break;
        }
    }
    let body = un.get(o..o + blen)?;
    let n = blen + 2;
    let mut w = 0usize;
    let mut put = |b: u8| -> Option<()> {
        *out.get_mut(w)? = b;
        w += 1;
        Some(())
    };
    put(0xba)?;
    put(0x01)?;
    let mut v = n;
    while v >= 0x80 {
        put((v as u8) | 0x80)?;
        v >>= 7;
    }
    put(v as u8)?;
    for &b in body {
        put(b)?;
    }
    put(3 << 3)?;
    put(d as u8)?;
    Some(w)
}

/// Back to the attract snapshot by a crossfade: its effect frame `fx` (submit_effect) and
/// uniforms `un` (set_uniforms, may be empty) load onto the deck NOT showing, and the
/// crossfade glides there over [`REVERT_FADE_MS`] from device ms `at_ms` (a mesh's shared
/// frame, or now); the brightness comes back with it. False when it can't (a power
/// transition holds deck B, or the frame does not load): the caller cuts instead.
///
/// # Safety
/// The pointers valid for their lengths. Loop task, under the player mutex.
#[no_mangle]
pub unsafe extern "C" fn lm_kiosk_revert_attract(fx: *const u8, fx_len: usize, un: *const u8, un_len: usize, at_ms: i64) -> bool {
    if fx.is_null() || fx_len == 0 {
        return false;
    }
    let to = if showing_deck() == DECK_A_IDX { DECK_B_IDX } else { DECK_A_IDX };
    if to == DECK_B_IDX && super::power_ffi::owns_deck_b() {
        return false;
    }
    let Some(CArm::SubmitEffect(s)) = client_arm(core::slice::from_raw_parts(fx, fx_len)) else { return false };
    let ok = matches!(
        submit_effect_view(&s, to, true).r#msg,
        Some(ledmapper_pb::ledmapper_::v1_::ServerMessage_::Msg::ResultReady(_))
    );
    if !ok {
        return false;
    }
    if !un.is_null() && un_len > 0 {
        let mut buf = [0u8; 600];
        if let Some(n) = uniforms_for_deck(core::slice::from_raw_parts(un, un_len), to, &mut buf) {
            let _ = super::handle_set_uniforms(&buf[..n]);
        }
    }
    let mode = player().crossfade_mode();
    sched_ffi::start_xf_ramp(to as f64, mode, REVERT_FADE_MS, sched_ffi::CURVE_EASE as u32, at_ms);
    let c = *addr_of!(CFG);
    if SHOW_BRIGHTNESS < 0.0 && c.has_attract {
        SHOW_BRIGHTNESS = c.brightness;
    }
    restore_brightness(at_ms, REVERT_FADE_MS);
    true
}

/// Tick bits.
pub const TICK_REVERT: u32 = 1;
pub const TICK_PUSH: u32 = 2;
/// D-719: disconnect the BLE central (an idle visitor gives way to the next phone).
pub const TICK_DROP_BLE: u32 = 4;
/// A return is fading: call [`lm_kiosk_wipe_poll`] (under the player mutex).
pub const TICK_WIPE: u32 = 8;

/// Every loop pass: track the connections (an unlock ends when its connection
/// drops), hold the timer while the owner is unlocked, and say whether a revert
/// is due (TICK_REVERT: the return to the show, then [`lm_kiosk_reverted`]) or
/// a status push is owed (TICK_PUSH: send [`lm_kiosk_build_push`] to each open
/// connection, then [`lm_kiosk_push_done`]).
///
/// # Safety
/// Loop task.
#[no_mangle]
pub unsafe extern "C" fn lm_kiosk_tick(now_ms: u32, wss_open: bool, ble_connected: bool) -> u32 {
    conns(&[(SRC_WSS, wss_open), (SRC_BLE, ble_connected)], now_ms);
    tick(now_ms)
}

/// [`lm_kiosk_tick`] for the P4 player, whose front end holds several sessions: bit `src`
/// of `open_mask` set = that connection is open (SRC_WSS, SRC_BLE, SRC_LINK2, SRC_LINK3).
///
/// # Safety
/// Loop task.
#[no_mangle]
pub unsafe extern "C" fn lm_kiosk_tick_conns(now_ms: u32, open_mask: u32) -> u32 {
    let mut l = [(0u8, false); 4];
    for (e, &src) in l.iter_mut().zip(PHONE_SRCS.iter()) {
        *e = (src, open_mask & (1 << src) != 0);
    }
    conns(&l, now_ms);
    tick(now_ms)
}

/// Whether connection `src` is owner-unlocked now (the P4 tells its front end, which
/// answers the mesh arms itself: they pass on an unlocked session only).
///
/// # Safety
/// Loop task.
#[no_mangle]
pub unsafe extern "C" fn lm_kiosk_unlocked(src: u8) -> bool {
    (*addr_of!(UNLOCKED)).get(src as usize).copied().unwrap_or(false)
}

/// Connection `src` ended (the P4: its front end reset that session): its unlock ends now,
/// not at the next tick, so a client that reuses the session id never finds it unlocked.
///
/// # Safety
/// Loop task.
#[no_mangle]
pub unsafe extern "C" fn lm_kiosk_drop(src: u8) {
    let i = src as usize;
    if i > 0 && i < N_SRC && i != SRC_MESH_VISITOR as usize {
        (*addr_of_mut!(UNLOCKED))[i] = false;
        (*addr_of_mut!(CONNECTED))[i] = false;
        (*addr_of_mut!(VISITOR_OK))[i] = false;
        (*addr_of_mut!(PLAYED))[i] = false;
    }
}

unsafe fn conns(l: &[(u8, bool)], now_ms: u32) {
    let conn = &mut *addr_of_mut!(CONNECTED);
    for &(src, up) in l {
        let i = src as usize;
        if conn[i] != up {
            conn[i] = up;
            // A new or dropped connection is never unlocked, nor a visitor.
            (*addr_of_mut!(UNLOCKED))[i] = false;
            (*addr_of_mut!(VISITOR_OK))[i] = false;
            (*addr_of_mut!(PLAYED))[i] = false;
            (*addr_of_mut!(LAST_PLAY_MS))[i] = now_ms;
            if src == SRC_BLE {
                DROP_ASKED = false;
            }
        }
    }
}

unsafe fn tick(now_ms: u32) -> u32 {
    let c = *addr_of!(CFG);
    let mut bits = 0;
    if c.enabled {
        if any_unlocked() {
            LAST_ACTIVITY_MS = now_ms;
        } else if (*addr_of!(REVERT_REQ)).is_some() && DIRTY {
            bits |= TICK_REVERT;
        } else if DIRTY
            && (c.has_attract || super::loop_ffi::lm_loop_active())
            && now_ms.wrapping_sub(LAST_ACTIVITY_MS) >= revert_after_ms(&c, visitor_connected(), MESH_HELD)
        {
            bits |= TICK_REVERT;
        }
        // D-719: one visitor at a time over BLE: an idle one gives way.
        let b = SRC_BLE as usize;
        if (*addr_of!(CONNECTED))[b]
            && !(*addr_of!(UNLOCKED))[b]
            && !DROP_ASKED
            && now_ms.wrapping_sub((*addr_of!(LAST_PLAY_MS))[b]) >= VISITOR_IDLE_MS
        {
            DROP_ASKED = true;
            bits |= TICK_DROP_BLE;
        }
    } else {
        REVERT_REQ = None;
    }
    if (*addr_of!(WIPE_SINCE)).is_some() {
        bits |= TICK_WIPE;
    }
    if PUSH_EVENT != EVENT_NONE {
        bits |= TICK_PUSH;
    }
    bits
}

/// The return to the show is due: the device ms it starts on (the visitor's "Back to the
/// show" frame, else now), and whether the gateway must relay it to its group (its own
/// idle timeout after it relayed a visitor's play: the members wait for it).
///
/// # Safety
/// Loop task.
#[no_mangle]
pub unsafe extern "C" fn lm_kiosk_revert_due(now_ms: i64, relay: *mut bool) -> i64 {
    let asked = (*addr_of_mut!(REVERT_REQ)).take();
    if !relay.is_null() {
        // A visitor's own "Back to the show" went through the mesh already.
        *relay = asked.is_none() && VISITOR_RELAYED;
    }
    asked.unwrap_or(now_ms).max(now_ms)
}

/// The show is coming back (the firmware started the fade): reset the timer, push, and
/// unload the scratch decks once faded ([`lm_kiosk_wipe_poll`]).
///
/// # Safety
/// Loop task.
#[no_mangle]
pub unsafe extern "C" fn lm_kiosk_reverted(now_ms: u32) {
    DIRTY = false;
    LAST_ACTIVITY_MS = now_ms;
    PUSH_EVENT = EVENT_REVERTED;
    MESH_HELD = false;
    VISITOR_RELAYED = false;
    REVERT_REQ = None;
    SHOW_BRIGHTNESS = -1.0;
    if (*addr_of!(SCRATCH)).iter().any(|&s| s) {
        WIPE_SINCE = Some(now_ms);
    }
}

/// The scratch wipe (docs/design/kiosk-mode.md): once the return's fade is over, every deck
/// holding a visitor's own effect that no longer shows is unloaded (its bytecode freed,
/// gone from list_decks / playback). Returns the decks unloaded (bit per deck), 0 while it
/// waits. After [`WIPE_GIVE_UP_MS`] a scratch deck still showing (the return could not
/// fade: nothing to fade to) stays, and the wipe ends.
///
/// # Safety
/// Loop task, under the player mutex.
#[no_mangle]
pub unsafe extern "C" fn lm_kiosk_wipe_poll(now_ms: u32) -> u32 {
    let Some(since) = WIPE_SINCE else { return 0 };
    if DIRTY {
        // A visitor played again before the fade was over: their look stays.
        WIPE_SINCE = None;
        return 0;
    }
    if sched_ffi::xf_ramping() {
        return 0;
    }
    let showing = showing_deck();
    let mut bits = 0;
    let scratch = &mut *addr_of_mut!(SCRATCH);
    for d in [DECK_A_IDX, DECK_B_IDX] {
        if scratch[d] && d != showing {
            if deck_renders(d) {
                fx_set_active(d, false);
            }
            fx_clear(d);
            scratch[d] = false;
            bits |= 1 << d;
        }
    }
    if !scratch.iter().any(|&s| s) || now_ms.wrapping_sub(since) >= WIPE_GIVE_UP_MS {
        WIPE_SINCE = None;
    }
    bits
}

/// A scratch effect is on a deck (kiosk_status.scratch_active; main.cpp's log).
///
/// # Safety
/// Loop task.
#[no_mangle]
pub unsafe extern "C" fn lm_kiosk_scratch_mask() -> u32 {
    let s = &*addr_of!(SCRATCH);
    s[0] as u32 | (s[1] as u32) << 1
}

/// The owed status push for connection `src` (SRC_WSS / SRC_BLE) into `out`.
///
/// # Safety
/// `out` writable for `cap`. Loop task.
#[no_mangle]
pub unsafe extern "C" fn lm_kiosk_build_push(src: u8, now_ms: u32, out: *mut u8, cap: usize) -> i32 {
    if out.is_null() {
        return -1;
    }
    write_status(src, now_ms, PUSH_EVENT, false, out, cap)
}

/// The owed push went out.
///
/// # Safety
/// Loop task.
#[no_mangle]
pub unsafe extern "C" fn lm_kiosk_push_done() {
    PUSH_EVENT = EVENT_NONE;
}

/// Kiosk mode off without the owner secret, from the USB console or the power rhythm: the
/// secret, the pass, the show and every other setting stay as they are.
unsafe fn turn_off() {
    if (*addr_of!(CFG)).enabled {
        CFG.enabled = false;
        cfg_changed();
        PUSH_EVENT = EVENT_CONFIG;
    }
    *addr_of_mut!(UNLOCKED) = [false; N_SRC];
}

/// The kiosk is on and its owner lets the power rhythm turn it off: main.cpp counts the
/// power-ons only then.
///
/// # Safety
/// Loop task.
#[no_mangle]
pub unsafe extern "C" fn lm_kiosk_power_unlock_on() -> bool {
    let c = &*addr_of!(CFG);
    c.enabled && c.power_unlock
}

/// The power rhythm was completed and confirmed (power_rhythm_core.h): kiosk mode off, if its
/// owner lets it. Returns whether it was turned off.
///
/// # Safety
/// Loop task.
#[no_mangle]
pub unsafe extern "C" fn lm_kiosk_power_unlock() -> bool {
    let on = lm_kiosk_power_unlock_on();
    if on {
        turn_off();
    }
    on
}

/// One console line after "kiosk" ("off" / "status"; empty = status). Writes a one-line human
/// reply into `out` (NUL-terminated) and returns its length, or -1 for an
/// unrecognised line. `off` disables the kiosk (persisted via the gen) and drops
/// every unlock — the recovery path when the owner secret is lost.
///
/// # Safety
/// `line` readable for `len`; `out` writable for `cap` (cap >= 1). Loop task.
#[no_mangle]
pub unsafe extern "C" fn lm_kiosk_console(line: *const u8, len: usize, out: *mut u8, cap: usize) -> i32 {
    if line.is_null() || out.is_null() || cap == 0 {
        return -1;
    }
    let l = core::slice::from_raw_parts(line, len);
    let word = l.split(|&b| b == b' ' || b == b'\r' || b == b'\n').find(|w| !w.is_empty()).unwrap_or(b"");
    if word.eq_ignore_ascii_case(b"off") {
        turn_off();
    } else if !word.is_empty() && !word.eq_ignore_ascii_case(b"status") {
        return -1;
    }
    let c = *addr_of!(CFG);
    let o = core::slice::from_raw_parts_mut(out, cap);
    let mut n = 0;
    let mut put = |s: &[u8]| {
        for &b in s {
            if n + 1 < o.len() {
                o[n] = b;
                n += 1;
            }
        }
    };
    put(b"[kiosk] ");
    put(if c.enabled { b"enabled" } else { b"disabled" });
    put(b" timeout=");
    let mut d = [0u8; 10];
    let mut i = d.len();
    let mut v = c.timeout_s;
    loop {
        i -= 1;
        d[i] = b'0' + (v % 10) as u8;
        v /= 10;
        if v == 0 {
            break;
        }
    }
    put(&d[i..]);
    put(b"s attract=");
    put(if c.has_attract { c.name() } else { b"(none)" });
    put(if c.secret_len > 0 { b" secret=set" } else { b" secret=unset" });
    put(if c.pass_gen == 0 {
        b" pass=none"
    } else if c.pass_needed() {
        b" pass=required"
    } else {
        b" pass=optional"
    });
    put(if DIRTY { b" showing=visitor" } else { b" showing=attract" });
    put(if c.visitor_mesh { b" mesh=group" } else { b" mesh=off" });
    put(if c.power_unlock { b" power_unlock=on" } else { b" power_unlock=off" });
    o[n] = 0;
    n as i32
}
