//! Gateway fan-out and aggregation (design §8.2, mesh M5): what a fixture the app is connected
//! to needs to command the whole mesh, and what a member needs to answer it.
//!
//! - **The relay allow-list** ([`relay_arm`]): the `ClientMessage` arms a member dispatches
//!   when they arrive over the mesh. Live look control: effect selection, uniforms,
//!   brightness, crossfade, keypoint blends, and an effect upload small enough for one mesh
//!   packet; and the group's wall-clock schedule (RTC PR-8, D-564: the app writes the same
//!   rules to every member of a group through the gateway, and each lamp fires its own):
//!   `set_schedule`, `delete_schedule` and `set_clock_config` (the location sun rules need);
//!   and loop mode (docs/design/loop-mode.md): `set_loop`, `delete_loop`, `loop_control`
//!   and `load_stored_effect` (the effects a loop plays are shared into every member's store
//!   with an effect share whose `submit_effect` has `store`).
//!   Never firmware updates, renames, Wi-Fi credentials or policy, trust, kiosk, or
//!   anything that reads bulk state. The gateway checks it before sending; every member checks
//!   it again before dispatching (a member never trusts the sender's check).
//! - **Scheduling** ([`with_apply_at`]): the gateway stamps `apply_at_ms` (on the mesh's show
//!   clock, which every member's time base follows, M4) into a discrete change, so the
//!   gateway and every member apply it on the same frame.
//! - **Replies** ([`ReplyMsg`], `REPLY` port, ACKed unicast to the gateway): op id, status,
//!   the inner arm and an error code.
//! - **Member status** ([`StatusMsg`], `STATUS` port, broadcast every 10 s and on change):
//!   firmware, uptime, heap, fps, brightness, mesh-time state and error, last error.
//! - **Topology** ([`crate::topo::TopoMsg`], `STATUS` port next to the status): room pose and
//!   radio neighbours, kept per member on every node.
//! - **Clock status** ([`crate::wallclock::ClockStatus`], `STATUS` port, its own small packet
//!   so an older gateway keeps decoding the 27-byte status): the wall clock's source and
//!   error (RTC PR-8).
//! - **Aggregation** ([`Fanout`]): the gateway's member table (from adverts, status and
//!   replies) and its pending operations; an operation completes when every expected member
//!   answered or its timeout passed, and becomes one [`OpResult`] (the app's `MeshResult`).
//!
//! Fixed-size, no allocation; wire formats big-endian like the rest of the layer.

use crate::backhaul::NodeId;
use crate::ports::Targets;
use crate::topo::{Topo, TopoMsg};
use crate::wallclock::ClockStatus;

/// `ClientMessage` arm numbers (ledmapper.proto) the relay policy names.
pub mod arm {
    /// A sensor driver (docs/design/sensor-core.md §8): a blob to the named members, loaded
    /// on arrival like a group module (docs/design/mesh-messaging.md §5).
    pub const SUBMIT_DRIVER: u32 = 51;
    pub const SUBMIT_EFFECT: u32 = 21;
    pub const SET_EFFECT: u32 = 22;
    pub const SET_UNIFORMS: u32 = 23;
    pub const SET_DEVICE_NAME: u32 = 27;
    pub const SET_BRIGHTNESS: u32 = 31;
    pub const SET_TIME_BASE: u32 = 38;
    pub const SET_CROSSFADE: u32 = 39;
    pub const BLEND_KEYPOINTS: u32 = 44;
    pub const OTA_BEGIN: u32 = 70;
    pub const SET_WIFI_POLICY: u32 = 90;
    pub const MESH_SEND: u32 = 99;
    pub const GET_MESH: u32 = 100;
    /// Membership and administration (mesh M7): never relayed.
    pub const MESH_ADMIN: u32 = 101;
    /// A deck's `shared state` (a catch-up's state blob; docs/design/fx-mesh-state-and-agents.md).
    pub const SET_FX_STATE: u32 = 102;
    /// Wall clock and schedules (RTC; docs/design/schedule.md).
    pub const SET_WALL_CLOCK: u32 = 111;
    pub const SET_CLOCK_CONFIG: u32 = 113;
    pub const SET_SCHEDULE: u32 = 114;
    pub const DELETE_SCHEDULE: u32 = 115;
    /// A fixture's LED-groups module (docs/design/led-groups.md §5.2): a gateway sends it
    /// as a blob to the targeted members, applied on arrival; never to every member.
    pub const SUBMIT_MODULE: u32 = 144;
    /// The effect store (docs/design/effect-store.md): a stored effect onto a deck.
    pub const LOAD_STORED_EFFECT: u32 = 141;
    /// Loop mode (docs/design/loop-mode.md).
    pub const SET_LOOP: u32 = 150;
    pub const DELETE_LOOP: u32 = 151;
    pub const LOOP_CONTROL: u32 = 153;
    /// A device's retained log (docs/design/device-log.md): read-only, never relayed as a
    /// control; a member answers it on the `DEVLOG` port ([`super::READ_ONLY`]).
    pub const GET_DEVICE_LOG: u32 = crate::devlog::GET_DEVICE_LOG;
    /// A topic value and the member's publication settings (docs/design/mesh-messaging.md
    /// §5): applied on this member only, never published on.
    pub const SET_TOPIC: u32 = 170;
    pub const CUE_SCENE: u32 = 171;
    pub const STORE_SCENE: u32 = 172;
}

/// The arms a member dispatches from the mesh (module docs). Not `set_wall_clock`: wall time
/// reaches members as the `CLOCK` record on mesh time ([`crate::wallclock`]), which a relayed
/// control's arrival time (hops, retries) can't match.
pub const RELAYED: [u32; 19] = [
    arm::SUBMIT_EFFECT,
    arm::SET_EFFECT,
    arm::SET_UNIFORMS,
    arm::SET_BRIGHTNESS,
    arm::SET_CROSSFADE,
    arm::BLEND_KEYPOINTS,
    arm::SET_FX_STATE,
    arm::SET_CLOCK_CONFIG,
    arm::SET_SCHEDULE,
    arm::DELETE_SCHEDULE,
    arm::SUBMIT_MODULE,
    arm::LOAD_STORED_EFFECT,
    arm::SET_LOOP,
    arm::DELETE_LOOP,
    arm::LOOP_CONTROL,
    arm::SUBMIT_DRIVER,
    arm::SET_TOPIC,
    // Scenes (mesh-messaging.md §4): every member keeps the scenes and shows its own entry.
    arm::CUE_SCENE,
    arm::STORE_SCENE,
];

/// The read-only arms a member answers from the mesh, on the `DEVLOG` port only
/// ([`crate::devlog`]): never on `CONTROL` or `VISITOR`, so no `mesh_send` carries them.
pub const READ_ONLY: [u32; 1] = [arm::GET_DEVICE_LOG];

/// The `DEVLOG` port's allow-list check (the member's, before its handler sees the request).
pub fn read_arm(inner: &[u8]) -> Result<u32, Refuse> {
    let (a, _) = client_arm(inner).ok_or(Refuse::Malformed)?;
    if READ_ONLY.contains(&a) {
        Ok(a)
    } else {
        Err(Refuse::NotAllowed(a))
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refuse {
    /// Not one protobuf `ClientMessage` arm (length-delimited, exactly the whole buffer).
    Malformed,
    /// A real arm, not on the allow-list.
    NotAllowed(u32),
}

impl Refuse {
    /// The code a member reports (and the gateway's `MeshResult` carries): the arm, or 0.
    pub fn code(self) -> u16 {
        match self {
            Refuse::Malformed => 0,
            Refuse::NotAllowed(a) => a.min(u16::MAX as u32) as u16,
        }
    }
}

fn varint(b: &[u8], o: &mut usize) -> Option<u64> {
    let mut v = 0u64;
    for shift in (0..64).step_by(7) {
        let x = *b.get(*o)?;
        *o += 1;
        v |= u64::from(x & 0x7f) << shift;
        if x & 0x80 == 0 {
            return Some(v);
        }
    }
    None
}

fn put_varint(mut v: u64, out: &mut [u8], o: &mut usize) -> Option<()> {
    loop {
        let b = (v & 0x7f) as u8;
        v >>= 7;
        *out.get_mut(*o)? = if v == 0 { b } else { b | 0x80 };
        *o += 1;
        if v == 0 {
            return Some(());
        }
    }
}

/// The arm of one encoded `ClientMessage` and its body's range (`key ‖ len ‖ body`, nothing
/// after it).
pub fn client_arm(inner: &[u8]) -> Option<(u32, core::ops::Range<usize>)> {
    let mut o = 0;
    let key = varint(inner, &mut o)?;
    if key & 7 != 2 || key >> 3 == 0 || key >> 3 > u32::MAX as u64 {
        return None;
    }
    let len = varint(inner, &mut o)? as usize;
    if o.checked_add(len)? != inner.len() {
        return None;
    }
    Some(((key >> 3) as u32, o..inner.len()))
}

/// The allow-list check: the inner's arm if a member may dispatch it.
pub fn relay_arm(inner: &[u8]) -> Result<u32, Refuse> {
    let (a, _) = client_arm(inner).ok_or(Refuse::Malformed)?;
    if RELAYED.contains(&a) {
        Ok(a)
    } else {
        Err(Refuse::NotAllowed(a))
    }
}

/// LoopControl.action RESUME (ledmapper.proto LoopAction): "Back to the show".
pub const LOOP_RESUME: u64 = 5;

/// A varint field `f` of a message body (top level), the last one if repeated.
fn varint_field(body: &[u8], f: u32) -> Option<Option<u64>> {
    let mut o = 0;
    let mut found = None;
    while o < body.len() {
        let key = varint(body, &mut o)?;
        match key & 7 {
            0 => {
                let v = varint(body, &mut o)?;
                if (key >> 3) as u32 == f {
                    found = Some(v);
                }
            }
            1 => o = o.checked_add(8)?,
            2 => {
                let n = varint(body, &mut o)? as usize;
                o = o.checked_add(n)?;
            }
            5 => o = o.checked_add(4)?,
            _ => return None,
        }
    }
    (o == body.len()).then_some(found)
}

/// The kiosk visitor scope (D-720, docs/design/kiosk-mode.md): what a visitor with the kiosk's
/// guest pass may send to the whole group through the gateway, and all a member applies from
/// the `VISITOR` port. Play only: an effect selection, uniforms, brightness, crossfade,
/// keypoint blends, one of the owner's stored effects, "Back to the show"
/// (`loop_control{resume}`), and the visitor's own effect (`submit_effect` without `store`,
/// shared as a scene). Never store writes, loops, schedules, settings or firmware.
pub fn visitor_arm(inner: &[u8]) -> Result<u32, Refuse> {
    let (a, body) = client_arm(inner).ok_or(Refuse::Malformed)?;
    let b = &inner[body];
    let ok = match a {
        arm::SET_EFFECT | arm::SET_UNIFORMS | arm::SET_BRIGHTNESS | arm::SET_CROSSFADE | arm::BLEND_KEYPOINTS | arm::LOAD_STORED_EFFECT => true,
        // SubmitEffect.store = 5: an effect-store write is the owner's.
        arm::SUBMIT_EFFECT => varint_field(b, 5).ok_or(Refuse::Malformed)?.unwrap_or(0) == 0,
        // LoopControl.action = 1.
        arm::LOOP_CONTROL => varint_field(b, 1).ok_or(Refuse::Malformed)? == Some(LOOP_RESUME),
        _ => false,
    };
    if ok {
        Ok(a)
    } else {
        Err(Refuse::NotAllowed(a))
    }
}

/// The `VISITOR` port's kinds (`kind ‖ body`).
pub mod visitor {
    /// A `CONTROL` body: `ControlHeader ‖ inner`.
    pub const CONTROL: u8 = 1;
    /// A scene ([`crate::blob::SceneMsg`]): the visitor's own effect, fetched and loaded.
    pub const SCENE: u8 = 2;
}

/// The `apply_at_ms` field number of a schedulable arm (ledmapper.proto).
pub fn apply_at_field(arm: u32) -> Option<u32> {
    match arm {
        arm::SET_EFFECT => Some(3),
        arm::SET_UNIFORMS => Some(5),
        arm::SET_BRIGHTNESS => Some(2),
        arm::SET_CROSSFADE => Some(4),
        arm::LOOP_CONTROL => Some(4),
        _ => None,
    }
}

/// Does the message body carry field `f` (top level)?
fn has_field(body: &[u8], f: u32) -> Option<bool> {
    let mut o = 0;
    while o < body.len() {
        let key = varint(body, &mut o)?;
        if (key >> 3) as u32 == f {
            return Some(true);
        }
        match key & 7 {
            0 => {
                varint(body, &mut o)?;
            }
            1 => o += 8,
            2 => {
                let n = varint(body, &mut o)? as usize;
                o = o.checked_add(n)?;
            }
            5 => o += 4,
            _ => return None,
        }
    }
    (o == body.len()).then_some(false)
}

/// `inner` with `apply_at_ms = at` added to its body, into `out`; None if the arm is not
/// schedulable, already carries one, or `out` is too small (the caller then sends it as is).
pub fn with_apply_at(inner: &[u8], at: u32, out: &mut [u8]) -> Option<usize> {
    let (a, body) = client_arm(inner)?;
    let f = apply_at_field(a)?;
    if has_field(&inner[body.clone()], f)? {
        return None;
    }
    let mut extra = [0u8; 12];
    let mut k = 0;
    put_varint(u64::from(f) << 3, &mut extra, &mut k)?;
    put_varint(u64::from(at), &mut extra, &mut k)?;
    let mut o = 0;
    put_varint((u64::from(a) << 3) | 2, out, &mut o)?;
    put_varint((body.len() + k) as u64, out, &mut o)?;
    let blen = body.len();
    out.get_mut(o..o + blen)?.copy_from_slice(&inner[body]);
    o += blen;
    out.get_mut(o..o + k)?.copy_from_slice(&extra[..k]);
    Some(o + k)
}

/// A member's answer to one relayed control.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum Status {
    Ok = 0,
    /// No answer before the operation's timeout (the gateway's verdict, never sent).
    Missing = 1,
    /// Not on the allow-list (or malformed): not dispatched.
    Refused = 2,
    /// Dispatched; the player answered with an error.
    Failed = 3,
}

impl Status {
    pub fn from_u8(v: u8) -> Option<Status> {
        Some(match v {
            0 => Status::Ok,
            1 => Status::Missing,
            2 => Status::Refused,
            3 => Status::Failed,
            _ => return None,
        })
    }
}

/// `REPLY` port body: `'R' ‖ op_id (4) ‖ status (1) ‖ arm (1) ‖ code (2)`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ReplyMsg {
    pub op_id: u32,
    pub status: Status,
    pub arm: u8,
    pub code: u16,
}

pub const T_REPLY: u8 = b'R';
pub const REPLY_LEN: usize = 9;

impl ReplyMsg {
    pub fn encode(&self, out: &mut [u8]) -> Option<usize> {
        let o = out.get_mut(..REPLY_LEN)?;
        o[0] = T_REPLY;
        o[1..5].copy_from_slice(&self.op_id.to_be_bytes());
        o[5] = self.status as u8;
        o[6] = self.arm;
        o[7..9].copy_from_slice(&self.code.to_be_bytes());
        Some(REPLY_LEN)
    }

    pub fn decode(b: &[u8]) -> Option<ReplyMsg> {
        if b.len() != REPLY_LEN || b[0] != T_REPLY {
            return None;
        }
        Some(ReplyMsg { op_id: u32::from_be_bytes(b[1..5].try_into().ok()?), status: Status::from_u8(b[5])?, arm: b[6], code: u16::from_be_bytes([b[7], b[8]]) })
    }
}

/// `STATUS` port tag of a member status (next to `T_PROBE` / `T_PENDING_JOIN`).
pub const T_STATUS: u8 = 0x23;
pub const STATUS_LEN: usize = 27;
/// A member broadcasts its status this often, and on a change of state.
pub const STATUS_EVERY_US: i64 = 10_000_000;
/// A member is listed while heard (advert, status, reply) within this long.
pub const MEMBER_STALE_US: i64 = 30_000_000;
/// How long a member that left (ejected or revoked: [`Fanout::forget`]) is not listed again
/// on what is still on its way from it: frames it sent before the command reached it, queued
/// in this gateway's RX ring or relayed by a neighbour. The mesh_app_e2e eject listed the
/// ejected fixture again ("Fixture FFCC · Not synced yet", no status) for the full
/// [`MEMBER_STALE_US`] after the forget, the fixture itself silent 3.6 ms after the command.
pub const GONE_US: i64 = 5_000_000;
const GONE: usize = 4;
/// `STATUS` port tag of a member's "leaving" note (ctrldrop C11): it is about to go off the
/// air (an update hands it to the loader, a planned restart), so the gateway stops waiting
/// for its answers at once. Body: the tag and an [`Away`] reason byte.
pub const T_LEAVING: u8 = 0x29;
pub const LEAVING_LEN: usize = 2;
/// Awaited operations in a row a member let time out without being heard at all (no
/// answer, no status, nothing) before the gateway counts it away (unannounced: a power cut,
/// out of range): from then on it is reported missing at once instead of holding an
/// operation slot for the whole timeout.
pub const SILENT_MISSES: u8 = 2;
/// What a member still had on its way when it said it was leaving (RX ring, relays) does not
/// count as hearing it back for this long (a reboot takes several seconds).
pub const LEAVING_GUARD_US: i64 = 2_000_000;
/// An away member is still an operation's target (reported missing: it missed that command)
/// for this long after it was last heard, past [`MEMBER_STALE_US`]: an update (the loader,
/// the new image's first boot) takes a minute or more, and a commit must not read as
/// complete while a fixture that missed it is just restarting. Later it is no target at all,
/// as any stale member.
pub const AWAY_LISTED_US: i64 = 300_000_000;

/// Why the gateway counts a member away (ctrldrop C11). Away members stay listed (the app
/// sees them) and are still sent everything; operations just do not wait for them, and
/// report them missing. Hearing from the member again (anything) clears it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[repr(u8)]
pub enum Away {
    #[default]
    Here = 0,
    /// It said it was leaving ([`T_LEAVING`]): an update or a planned restart.
    Leaving = 1,
    /// It let [`SILENT_MISSES`] awaited operations time out unheard.
    Silent = 2,
}

/// A member's status (design §5.4, the compact subset a C6 gateway keeps).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct StatusMsg {
    pub firmware: u32,
    pub uptime_s: u32,
    pub heap_free: u32,
    pub heap_min: u32,
    pub fps: u16,
    /// 0..=255 (brightness × 255).
    pub brightness: u8,
    /// Mesh time: 0 unsynced, 1 forming, 2 synced.
    pub sync: u8,
    /// Mesh-time error estimate (µs, saturating).
    pub time_err_us: u16,
    /// The last relayed control this member refused or failed (its code), 0 if none.
    pub last_error: u16,
    /// The op id of that control.
    pub last_error_op: u32,
}

impl StatusMsg {
    pub fn encode(&self, out: &mut [u8]) -> Option<usize> {
        let o = out.get_mut(..STATUS_LEN)?;
        o[0] = T_STATUS;
        o[1..5].copy_from_slice(&self.firmware.to_be_bytes());
        o[5..9].copy_from_slice(&self.uptime_s.to_be_bytes());
        o[9..13].copy_from_slice(&self.heap_free.to_be_bytes());
        o[13..17].copy_from_slice(&self.heap_min.to_be_bytes());
        o[17..19].copy_from_slice(&self.fps.to_be_bytes());
        o[19] = self.brightness;
        o[20] = self.sync;
        o[21..23].copy_from_slice(&self.time_err_us.to_be_bytes());
        o[23..25].copy_from_slice(&self.last_error.to_be_bytes());
        // The op id's low 16 bits: enough to match it to the app's recent ops.
        o[25..27].copy_from_slice(&(self.last_error_op as u16).to_be_bytes());
        Some(STATUS_LEN)
    }

    pub fn decode(b: &[u8]) -> Option<StatusMsg> {
        if b.len() != STATUS_LEN || b[0] != T_STATUS {
            return None;
        }
        let u32_at = |i: usize| u32::from_be_bytes([b[i], b[i + 1], b[i + 2], b[i + 3]]);
        let u16_at = |i: usize| u16::from_be_bytes([b[i], b[i + 1]]);
        Some(StatusMsg {
            firmware: u32_at(1),
            uptime_s: u32_at(5),
            heap_free: u32_at(9),
            heap_min: u32_at(13),
            fps: u16_at(17),
            brightness: b[19],
            sync: b[20],
            time_err_us: u16_at(21),
            last_error: u16_at(23),
            last_error_op: u32::from(u16_at(25)),
        })
    }

    /// A change worth an early broadcast (not the counters that move every second).
    pub fn differs(&self, o: &StatusMsg) -> bool {
        self.sync != o.sync || self.brightness != o.brightness || self.last_error != o.last_error || self.last_error_op != o.last_error_op || self.firmware != o.firmware
    }
}

/// `STATUS` port tag of a member's [`CapsMsg`].
pub const T_CAPS: u8 = 0x28;
/// A member's capabilities go out this often (members that joined or rebooted since),
/// and at once on a change.
pub const CAPS_EVERY_US: i64 = 60_000_000;

/// What a member can hold, for the gateway's member list (`MeshMember.fx_max`): its own small
/// message, so an older gateway still decodes the 27-byte status (and ignores this tag).
/// Also where it is on the LAN (`MeshMember.lan_host`), so the app can reach a member it has
/// never saved (one added over the mesh: a browser can't discover it). Appended fields: an
/// older gateway reads the first five bytes and ignores the rest.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct CapsMsg {
    /// The biggest `.fxb` it holds (the firmware's FX_MAX_BYTES; 0 = it doesn't say).
    pub fx_max: u32,
    /// Its leased IPv4 address on the AP's network, network order ([0; 4] = none: not leased,
    /// a camping member, or older firmware). Its app server is `wss://<it>/ws`.
    pub ipv4: [u8; 4],
}

impl CapsMsg {
    /// The shortest caps message (the first version: the tag and `fx_max`).
    pub const LEN: usize = 1 + 4;
    /// This version's: + `ipv4`.
    pub const MAX_LEN: usize = Self::LEN + 4;

    pub fn encode(&self, out: &mut [u8]) -> Option<usize> {
        let o = out.get_mut(..Self::MAX_LEN)?;
        o[0] = T_CAPS;
        o[1..5].copy_from_slice(&self.fx_max.to_be_bytes());
        o[5..9].copy_from_slice(&self.ipv4);
        Some(Self::MAX_LEN)
    }

    /// Later versions may append fields: ignored. The first version's five bytes say no address.
    pub fn decode(b: &[u8]) -> Option<CapsMsg> {
        if b.len() < Self::LEN || b[0] != T_CAPS {
            return None;
        }
        let ipv4 = b.get(5..9).and_then(|x| x.try_into().ok()).unwrap_or([0; 4]);
        Some(CapsMsg { fx_max: u32::from_be_bytes([b[1], b[2], b[3], b[4]]), ipv4 })
    }

    /// Its address, if it said one.
    pub fn host(&self) -> Option<[u8; 4]> {
        (self.ipv4 != [0; 4]).then_some(self.ipv4)
    }
}

/// One member as the gateway knows it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Member {
    pub node: NodeId,
    pub seen_us: i64,
    pub status: Option<StatusMsg>,
    pub status_us: i64,
    /// Its room pose, neighbours and hop count ([`crate::topo`]).
    pub topo: Topo,
    /// Its wall clock's source and error, and when it said so (RTC PR-8).
    pub clock: Option<(ClockStatus, i64)>,
    /// What it can hold ([`CapsMsg`]; None from older firmware, or not yet heard).
    pub caps: Option<CapsMsg>,
    /// Away (ctrldrop C11): operations do not wait for it. Since `away_us`.
    pub away: Away,
    pub away_us: i64,
    /// Awaited operations it let time out unheard, in a row.
    pub misses: u8,
}

impl Member {
    fn new(node: NodeId, now_us: i64) -> Member {
        Member { node, seen_us: now_us, status: None, status_us: 0, topo: Topo::EMPTY, clock: None, caps: None, away: Away::Here, away_us: 0, misses: 0 }
    }
}

/// One relayed control the gateway is collecting answers for (or has finished).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct OpResult<const N: usize> {
    pub op_id: u32,
    /// The app connection that sent it (where the result is pushed).
    pub conn: usize,
    pub arm: u8,
    pub started_us: i64,
    pub deadline_us: i64,
    pub n: usize,
    pub nodes: [NodeId; N],
    /// [`Status`] per node (`Missing` until it answers).
    pub status: [Status; N],
    pub code: [u16; N],
    /// ms from sending to the answer.
    pub latency_ms: [u16; N],
    /// Every expected member answered (vs. the timeout ran out).
    pub complete: bool,
    /// Sent to a group: members outside it never answer, so its timeouts say nothing about
    /// who is away.
    pub group: bool,
}

impl<const N: usize> OpResult<N> {
    pub fn answered(&self) -> usize {
        self.status[..self.n].iter().filter(|s| **s != Status::Missing).count()
    }
}

/// Operations a gateway collects at once (the oldest is finished early to make room).
pub const OPS: usize = 4;
/// Finished results waiting for the device to push them.
pub const DONE: usize = 2;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct FanoutStats {
    pub ops: u32,
    pub complete: u32,
    pub timed_out: u32,
    pub replies: u32,
    pub stray_replies: u32,
    pub statuses: u32,
    pub evicted: u32,
    /// Members that said they were leaving, members counted away for silence, and operations
    /// finished early because everyone they still waited for was away (ctrldrop C11).
    pub leaving: u32,
    pub silent: u32,
    pub settled_away: u32,
    /// Awaited commands sent again to members that had not answered (#955), and those
    /// dropped unsent (no outbox room).
    pub resent: u32,
    pub resend_dropped: u32,
    /// Copies sealed anew for members the command had no entry for (stack.rs RESEND_LATE).
    pub resealed: u32,
    /// Kept commands a newer one setting the same thing replaced (stack.rs `same_setting`).
    pub resend_superseded: u32,
    /// Kept commands dropped for a newer one with every slot taken (stack.rs RESENDS).
    pub resend_evicted: u32,
    /// Answers credited to an operation a newer one superseded (stack.rs `covered`).
    pub covered: u32,
    /// Member side: copies of a command already run, answered again from `answered` (stack.rs).
    pub reanswered: u32,
    /// Gateway side: commands held for a member until the effect change before them reached
    /// it (stack.rs `held_behind`).
    pub ordered: u32,
}

/// The gateway's member table and pending operations (`N` members).
pub struct Fanout<const N: usize> {
    pub members: [Option<Member>; N],
    ops: [Option<OpResult<N>>; OPS],
    done: [Option<OpResult<N>>; DONE],
    /// The last finished operation (`MeshState.last_result`).
    pub last: Option<OpResult<N>>,
    pub stats: FanoutStats,
    /// Members that left, until when they stay unlisted ([`GONE_US`]).
    gone: [Option<(NodeId, i64)>; GONE],
}

impl<const N: usize> Default for Fanout<N> {
    fn default() -> Self {
        Self::new()
    }
}

impl<const N: usize> Fanout<N> {
    pub const fn new() -> Self {
        Fanout {
            members: [None; N],
            ops: [None; OPS],
            done: [None; DONE],
            last: None,
            stats: FanoutStats { ops: 0, complete: 0, timed_out: 0, replies: 0, stray_replies: 0, statuses: 0, evicted: 0, leaving: 0, silent: 0, settled_away: 0, resent: 0, resend_dropped: 0, resealed: 0, resend_superseded: 0, resend_evicted: 0, covered: 0, reanswered: 0, ordered: 0 },
            gone: [None; GONE],
        }
    }

    /// `node` was heard from (an advert, a status, a reply): keep it listed. None (not
    /// listed) for a member that left within [`GONE_US`].
    pub fn touch(&mut self, now_us: i64, node: NodeId) -> Option<&mut Member> {
        if self.gone.iter().flatten().any(|&(n, until)| n == node && now_us < until) {
            return None;
        }
        let i = self
            .members
            .iter()
            .position(|m| m.is_some_and(|m| m.node == node))
            .or_else(|| self.members.iter().position(|m| m.is_none()))
            .unwrap_or_else(|| (0..N).min_by_key(|&i| self.members[i].map_or(i64::MIN, |m| m.seen_us)).unwrap_or(0));
        let m = self.members[i].get_or_insert(Member::new(node, now_us));
        if m.node != node {
            *m = Member::new(node, now_us);
        }
        m.seen_us = now_us;
        // Heard: it is back (but not on what was still on its way when it said it was leaving).
        if m.away != Away::Leaving || now_us - m.away_us >= LEAVING_GUARD_US {
            m.away = Away::Here;
            m.misses = 0;
        }
        Some(m)
    }

    /// Is `node` counted away (ctrldrop C11)?
    pub fn is_away(&self, node: NodeId) -> bool {
        self.members.iter().flatten().any(|m| m.node == node && m.away != Away::Here)
    }

    /// Members counted away, and why.
    pub fn away(&self) -> impl Iterator<Item = (NodeId, Away)> + '_ {
        self.members.iter().flatten().filter(|m| m.away != Away::Here).map(|m| (m.node, m.away))
    }

    /// `node` said it is leaving ([`T_LEAVING`]): nothing waits for it from now on, and the
    /// operations waiting only for it finish now (reported missing: it did not get them, or
    /// cannot say it did).
    pub fn leaving(&mut self, now_us: i64, node: NodeId) {
        if self.gone.iter().flatten().any(|&(n, until)| n == node && now_us < until) {
            return;
        }
        let i = self
            .members
            .iter()
            .position(|m| m.is_some_and(|m| m.node == node))
            .or_else(|| self.members.iter().position(|m| m.is_none()))
            .unwrap_or_else(|| (0..N).min_by_key(|&i| self.members[i].map_or(i64::MIN, |m| m.seen_us)).unwrap_or(0));
        let m = self.members[i].get_or_insert(Member::new(node, now_us));
        if m.node != node {
            *m = Member::new(node, now_us);
        }
        m.seen_us = now_us;
        m.away = Away::Leaving;
        m.away_us = now_us;
        self.stats.leaving += 1;
        self.settle_all();
    }

    /// Finish the pending operations that now wait only for away members, as many as the
    /// results queue has room for: one member counted away can settle every pending
    /// operation at once, more than [`DONE`] holds, and an overflow would lose the oldest
    /// result (the app's commit never answered). The rest stay pending, waiting for nobody,
    /// and [`Self::poll`] settles them once the device has taken the earlier results.
    fn settle_all(&mut self) {
        for i in 0..OPS {
            if !self.done.iter().any(|d| d.is_none()) {
                return;
            }
            if let Some(mut o) = self.ops[i] {
                if o.answered() == o.n {
                    // Answered by all while the queue was full (`on_reply`).
                    self.ops[i] = None;
                    o.complete = true;
                    self.stats.complete += 1;
                    self.finish(o);
                } else if self.waiting(&o) == 0 {
                    self.ops[i] = None;
                    self.stats.settled_away += 1;
                    self.finish(o);
                }
            }
        }
    }

    /// Members operation `op_id` (open, from connection `conn`) still waits for, and its
    /// deadline; None once it finished. What a resend of its command is for (#955).
    pub fn still_waiting(&self, conn: usize, op_id: u32) -> Option<(usize, i64)> {
        let o = self.ops.iter().flatten().find(|o| o.op_id == op_id && o.conn == conn)?;
        Some((self.waiting(o), o.deadline_us))
    }

    /// Is operation `op_id` still open?
    pub fn is_open(&self, op_id: u32) -> bool {
        self.ops.iter().flatten().any(|o| o.op_id == op_id)
    }

    /// Does open operation `op_id` list `node` without its answer yet?
    pub fn expects(&self, op_id: u32, node: NodeId) -> bool {
        self.ops.iter().flatten().find(|o| o.op_id == op_id).is_some_and(|o| (0..o.n).any(|k| o.nodes[k] == node && o.status[k] == Status::Missing))
    }

    /// Is operation `op_id` (open, from connection `conn`) still waiting for `node`?
    pub fn waits_for(&self, conn: usize, op_id: u32, node: NodeId) -> bool {
        self.ops.iter().flatten().find(|o| o.op_id == op_id && o.conn == conn).is_some_and(|o| (0..o.n).any(|k| o.nodes[k] == node && o.status[k] == Status::Missing && !self.is_away(node)))
    }

    /// The members operation `op_id` still waits for, into `out` (how many).
    pub fn waiting_nodes(&self, conn: usize, op_id: u32, out: &mut [NodeId]) -> usize {
        let Some(o) = self.ops.iter().flatten().find(|o| o.op_id == op_id && o.conn == conn) else { return 0 };
        let mut n = 0;
        for k in 0..o.n {
            if n < out.len() && o.status[k] == Status::Missing && !self.is_away(o.nodes[k]) {
                out[n] = o.nodes[k];
                n += 1;
            }
        }
        n
    }

    /// Members `o` still waits for: unanswered and not away.
    fn waiting(&self, o: &OpResult<N>) -> usize {
        (0..o.n).filter(|&k| o.status[k] == Status::Missing && !self.is_away(o.nodes[k])).count()
    }

    /// `node` left the mesh (ejected or revoked by the admin): stop listing it now, not
    /// [`MEMBER_STALE_US`] later.
    /// What it sent before it left is not taken for its being heard (for [`GONE_US`]).
    pub fn forget(&mut self, now_us: i64, node: NodeId) {
        for m in self.members.iter_mut() {
            if m.is_some_and(|m| m.node == node) {
                *m = None;
            }
        }
        let i = self
            .gone
            .iter()
            .position(|g| g.is_none_or(|(n, until)| n == node || now_us >= until))
            .unwrap_or_else(|| (0..GONE).min_by_key(|&i| self.gone[i].map_or(i64::MIN, |g| g.1)).unwrap_or(0));
        self.gone[i] = Some((node, now_us + GONE_US));
    }

    pub fn on_status(&mut self, now_us: i64, node: NodeId, s: StatusMsg) {
        self.stats.statuses += 1;
        if let Some(m) = self.touch(now_us, node) {
            m.status = Some(s);
            m.status_us = now_us;
        }
    }

    /// A member's topology message ([`crate::topo`]).
    pub fn on_topo(&mut self, now_us: i64, node: NodeId, t: &TopoMsg) {
        if let Some(m) = self.touch(now_us, node) {
            m.topo.apply(now_us, t);
        }
    }

    /// A member's clock status ([`crate::wallclock::ClockStatus`]).
    pub fn on_clock(&mut self, now_us: i64, node: NodeId, c: ClockStatus) {
        if let Some(m) = self.touch(now_us, node) {
            m.clock = Some((c, now_us));
        }
    }

    /// A member's capabilities ([`CapsMsg`]).
    pub fn on_caps(&mut self, now_us: i64, node: NodeId, c: CapsMsg) {
        if let Some(m) = self.touch(now_us, node) {
            m.caps = Some(c);
        }
    }

    /// Hops a status-port message from `node` took to get here (1 = a direct neighbour).
    pub fn note_hops(&mut self, node: NodeId, hops: u8) {
        if let Some(m) = self.members.iter_mut().flatten().find(|m| m.node == node) {
            m.topo.hops = hops;
        }
    }

    /// A live member's entry (its status and topology), e.g. a peer's pose.
    pub fn member(&self, now_us: i64, node: NodeId) -> Option<&Member> {
        self.live(now_us).find(|m| m.node == node)
    }

    /// Members heard within [`MEMBER_STALE_US`].
    pub fn live(&self, now_us: i64) -> impl Iterator<Item = &Member> {
        self.members.iter().flatten().filter(move |m| now_us - m.seen_us < MEMBER_STALE_US)
    }

    /// Start collecting answers to `op_id` from the live members `targets` names (all live
    /// members for `All` and a group: the gateway does not know their groups; a member outside
    /// the group never answers and is reported missing).
    pub fn begin(&mut self, now_us: i64, conn: usize, op_id: u32, arm: u8, targets: &Targets, timeout_us: i64, me: NodeId) -> usize {
        let mut r = OpResult { op_id, conn, arm, started_us: now_us, deadline_us: now_us + timeout_us.max(1), n: 0, nodes: [0; N], status: [Status::Missing; N], code: [0; N], latency_ms: [0; N], complete: false, group: matches!(targets, Targets::Group(_)) };
        let add = |r: &mut OpResult<N>, id: NodeId| {
            if id != me && r.n < N && !r.nodes[..r.n].contains(&id) {
                r.nodes[r.n] = id;
                r.n += 1;
            }
        };
        match targets {
            Targets::Nodes { ids, n } => ids[..*n as usize].iter().for_each(|&id| add(&mut r, id)),
            _ => {
                let live: [Option<NodeId>; N] = core::array::from_fn(|i| {
                    self.members[i]
                        .filter(|m| {
                            let quiet = now_us - m.seen_us;
                            quiet < MEMBER_STALE_US || (m.away != Away::Here && quiet < AWAY_LISTED_US)
                        })
                        .map(|m| m.node)
                });
                live.iter().flatten().for_each(|&id| add(&mut r, id));
            }
        }
        self.stats.ops += 1;
        let n = r.n;
        if n == 0 {
            r.complete = true;
            self.finish(r);
            return 0;
        }
        // Away members are listed (reported missing: the truth for a commit) but not waited
        // for: an operation that waits for nobody finishes now and holds no slot (if the
        // results queue is full, it takes a slot and the next poll settles it).
        let n = self.waiting(&r);
        if n == 0 && self.done.iter().any(|d| d.is_none()) {
            self.stats.settled_away += 1;
            self.finish(r);
            return 0;
        }
        let slot = match self.ops.iter().position(|o| o.is_none()) {
            Some(i) => i,
            None => {
                // Finish the oldest early to make room.
                let i = (0..OPS).min_by_key(|&i| self.ops[i].map_or(i64::MAX, |o| o.started_us)).unwrap_or(0);
                if let Some(o) = self.ops[i].take() {
                    self.stats.evicted += 1;
                    self.finish(o);
                }
                i
            }
        };
        self.ops[slot] = Some(r);
        n
    }

    pub fn on_reply(&mut self, now_us: i64, from: NodeId, r: &ReplyMsg) {
        self.touch(now_us, from);
        let Some(i) = self.ops.iter().position(|o| o.is_some_and(|o| o.op_id == r.op_id)) else {
            self.stats.stray_replies += 1;
            return;
        };
        let o = self.ops[i].as_mut().expect("found");
        let Some(k) = o.nodes[..o.n].iter().position(|&n| n == from) else {
            // Not expected (it joined after the send): note it, if there is room.
            if o.n < N {
                o.nodes[o.n] = from;
                o.n += 1;
                return self.on_reply(now_us, from, r);
            }
            self.stats.stray_replies += 1;
            return;
        };
        self.stats.replies += 1;
        o.status[k] = r.status;
        o.code[k] = r.code;
        o.latency_ms[k] = ((now_us - o.started_us).max(0) / 1_000).min(u16::MAX as i64) as u16;
        let o = *o;
        if (o.answered() == o.n || self.waiting(&o) == 0) && !self.done.iter().any(|d| d.is_none()) {
            // Finished, but the results queue is full (one answer can finish several
            // operations: the stack's covered ones). It stays here, waiting for nobody, and
            // `settle_all` finishes it once the device has taken a result (or its deadline
            // does, into the full queue as before: held at most that long).
            self.last = Some(OpResult { complete: o.answered() == o.n, ..o });
            return;
        }
        if o.answered() == o.n {
            let mut o = self.ops[i].take().expect("found");
            o.complete = true;
            self.stats.complete += 1;
            self.finish(o);
        } else if self.waiting(&o) == 0 {
            // Everyone else is away: done, not complete (they are reported missing).
            self.ops[i] = None;
            self.stats.settled_away += 1;
            self.finish(o);
        }
    }

    /// Time out what is due.
    pub fn poll(&mut self, now_us: i64) {
        for i in 0..OPS {
            if self.ops[i].is_some_and(|o| now_us >= o.deadline_us) {
                let mut o = self.ops[i].take().expect("due");
                if o.answered() == o.n {
                    // Answered by all, held for room the device never made: complete.
                    o.complete = true;
                    self.stats.complete += 1;
                    self.finish(o);
                    continue;
                }
                self.stats.timed_out += 1;
                // A member that let it time out without being heard at all since it was sent
                // (bounded: SILENT_MISSES operations in a row) is counted away until heard.
                for k in 0..o.n {
                    if o.group || o.status[k] != Status::Missing {
                        continue;
                    }
                    if let Some(m) = self.members.iter_mut().flatten().find(|m| m.node == o.nodes[k]) {
                        if m.away == Away::Here && m.seen_us < o.started_us {
                            m.misses = m.misses.saturating_add(1);
                            if m.misses >= SILENT_MISSES {
                                m.away = Away::Silent;
                                m.away_us = now_us;
                                self.stats.silent += 1;
                            }
                        }
                    }
                }
                self.finish(o);
            }
        }
        // Newly away members, and settlements a full results queue held back.
        self.settle_all();
    }

    fn finish(&mut self, o: OpResult<N>) {
        self.last = Some(o);
        match self.done.iter().position(|d| d.is_none()) {
            Some(i) => self.done[i] = Some(o),
            None => {
                // The device is not draining: keep the newest.
                self.done.rotate_left(1);
                self.done[DONE - 1] = Some(o);
            }
        }
    }

    /// The next finished operation to push to the app.
    pub fn take_done(&mut self) -> Option<OpResult<N>> {
        let i = self.done.iter().position(|d| d.is_some())?;
        self.done[i].take()
    }

    /// Finished operation `op_id`, taken out of the queue (an operation the device consumes
    /// itself: the first phase of an effect share, M6).
    pub fn take_done_op(&mut self, op_id: u32) -> Option<OpResult<N>> {
        if let Some(i) = self.done.iter().position(|d| d.is_some_and(|d| d.op_id == op_id)) {
            return self.done[i].take();
        }
        // Finished but held for room in the queue (`on_reply`): taken straight from its slot.
        let i = self.ops.iter().position(|o| o.is_some_and(|o| o.op_id == op_id && self.waiting(&o) == 0))?;
        let mut o = self.ops[i].take()?;
        o.complete = o.answered() == o.n;
        if o.complete {
            self.stats.complete += 1;
        } else {
            self.stats.settled_away += 1;
        }
        self.last = Some(o);
        Some(o)
    }

    /// Operations still waiting for a member's answer (not those finished and held for room
    /// in the results queue).
    pub fn awaiting(&self) -> usize {
        self.ops.iter().flatten().filter(|o| self.waiting(o) > 0).count()
    }

    pub fn pending(&self) -> usize {
        self.ops.iter().flatten().count()
    }

    /// Is operation `op_id` still collecting answers?
    pub fn has_op(&self, op_id: u32) -> bool {
        self.ops.iter().flatten().any(|o| o.op_id == op_id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The `STATUS` port's message tags are distinct: a reused tag sends one feature's
    /// messages to the other's handler (the leaving note shared 0x26 with nearby reports
    /// once both had landed, and the gateway never heard a member leave).
    #[test]
    fn status_port_tags_are_distinct() {
        let tags = [
            crate::msg::T_PENDING_JOIN,
            crate::msg::T_PROBE,
            T_STATUS,
            crate::topo::T_TOPO,
            crate::wallclock::T_CLOCK_STATUS,
            crate::nearby::T_NEARBY,
            crate::nearby::T_NEARBY_ASK,
            T_CAPS,
            T_LEAVING,
        ];
        for (i, a) in tags.iter().enumerate() {
            assert!(!tags[i + 1..].contains(a), "STATUS tag {a:#04x} used twice");
        }
    }

    /// set_brightness{brightness: 0.5} as the app encodes it (field 31, LEN; float field 1).
    fn brightness() -> Vec<u8> {
        let body = [0x0d, 0, 0, 0, 0x3f];
        let mut v = vec![0xfa, 0x01, body.len() as u8];
        v.extend_from_slice(&body);
        v
    }

    #[test]
    fn allow_list() {
        assert_eq!(relay_arm(&brightness()), Ok(arm::SET_BRIGHTNESS));
        // set_device_name{name: "x"} (27), ota_begin{} (70), set_wifi_policy{} (90).
        assert_eq!(relay_arm(&[0xda, 0x01, 3, 0x0a, 1, b'x']), Err(Refuse::NotAllowed(27)));
        assert_eq!(relay_arm(&[0xb2, 0x04, 0]), Err(Refuse::NotAllowed(70)));
        assert_eq!(relay_arm(&[0xd2, 0x05, 0]), Err(Refuse::NotAllowed(90)));
        // A group's schedule goes to every member (RTC PR-8); wall time itself does not.
        assert_eq!(relay_arm(&[0x92, 0x07, 0]), Ok(arm::SET_SCHEDULE));
        assert_eq!(relay_arm(&[0x9a, 0x07, 0]), Ok(arm::DELETE_SCHEDULE));
        assert_eq!(relay_arm(&[0x8a, 0x07, 0]), Ok(arm::SET_CLOCK_CONFIG));
        assert_eq!(relay_arm(&[0xfa, 0x06, 0]), Err(Refuse::NotAllowed(arm::SET_WALL_CLOCK)));
        // A group module (field 144: key 0x82 0x09).
        assert_eq!(relay_arm(&[0x82, 0x09, 0]), Ok(arm::SUBMIT_MODULE));
        // A group's loops and the stored effects they play; reading them back does not.
        assert_eq!(relay_arm(&[0xb2, 0x09, 0]), Ok(arm::SET_LOOP));
        assert_eq!(relay_arm(&[0xba, 0x09, 0]), Ok(arm::DELETE_LOOP));
        assert_eq!(relay_arm(&[0xca, 0x09, 0]), Ok(arm::LOOP_CONTROL));
        assert_eq!(relay_arm(&[0xea, 0x08, 0]), Ok(arm::LOAD_STORED_EFFECT));
        assert_eq!(relay_arm(&[0xc2, 0x09, 0]), Err(Refuse::NotAllowed(152)));
        // Topics and drivers (mesh-messaging.md §5): a topic value or publication setting
        // (170: 0xd2 0x0a) and a driver (51: 0x9a 0x03); removing one is not relayed.
        assert_eq!(relay_arm(&[0xd2, 0x0a, 0]), Ok(arm::SET_TOPIC));
        assert_eq!(relay_arm(&[0x9a, 0x03, 0]), Ok(arm::SUBMIT_DRIVER));
        assert_eq!(relay_arm(&[0xa2, 0x03, 0]), Err(Refuse::NotAllowed(52)));
        // A fixture's own map, topology and groups never ride the mesh: a member keeps what
        // was built on its map (#1453) whatever a gateway relays.
        assert_eq!(relay_arm(&[0x6a, 0]), Err(Refuse::NotAllowed(13)));
        assert_eq!(relay_arm(&[0x82, 0x01, 0]), Err(Refuse::NotAllowed(16)));
        assert_eq!(relay_arm(&[0xfa, 0x08, 0]), Err(Refuse::NotAllowed(143)));
        // Trailing bytes, a varint arm, a short body, nothing.
        let mut b = brightness();
        b.push(0);
        assert_eq!(relay_arm(&b), Err(Refuse::Malformed));
        assert_eq!(relay_arm(&[0xf8, 0x01, 1]), Err(Refuse::Malformed));
        assert_eq!(relay_arm(&brightness()[..4]), Err(Refuse::Malformed));
        assert_eq!(relay_arm(&[]), Err(Refuse::Malformed));
        assert_eq!(Refuse::NotAllowed(27).code(), 27);
    }

    /// get_device_log (161: key 0x8a 0x0a) is read-only: the DEVLOG port's allow-list takes
    /// it, the control and visitor lists never do (a mesh_send can't fan it out), and nothing
    /// else passes the read-only list.
    #[test]
    fn device_log_is_read_only() {
        let get = [0x8a, 0x0a, 2, 0x28, 2];
        assert_eq!(read_arm(&get), Ok(arm::GET_DEVICE_LOG));
        assert_eq!(relay_arm(&get), Err(Refuse::NotAllowed(arm::GET_DEVICE_LOG)));
        assert_eq!(visitor_arm(&get), Err(Refuse::NotAllowed(arm::GET_DEVICE_LOG)));
        assert_eq!(read_arm(&brightness()), Err(Refuse::NotAllowed(arm::SET_BRIGHTNESS)));
        assert_eq!(read_arm(&[0xda, 0x01, 3, 0x0a, 1, b'x']), Err(Refuse::NotAllowed(27)));
        assert_eq!(read_arm(&get[..3]), Err(Refuse::Malformed));
        for a in RELAYED {
            assert!(!READ_ONLY.contains(&a));
        }
    }

    /// The app's and the agent's copy of the relay list (web/src/net/mesh.ts
    /// MESH_FIRMWARE_RELAYED, with each arm's field number) is this list.
    #[test]
    fn the_web_relay_list_is_this_one() {
        let path = std::env::var("MESH_RELAY_TS").expect("MESH_RELAY_TS (the test's BUILD env)");
        let ts = std::fs::read_to_string(path).expect("web/src/net/mesh.ts");
        let start = ts.find("MESH_FIRMWARE_RELAYED").expect("the list");
        let body = &ts[start..start + ts[start..].find("]);").expect("its end")];
        let mut web: std::vec::Vec<u32> = body
            .lines()
            .filter_map(|l| l.trim().strip_prefix("[\"")?.split(", ").nth(1)?.trim_end_matches("],").parse().ok())
            .collect();
        web.sort_unstable();
        let mut fw = RELAYED.to_vec();
        fw.sort_unstable();
        assert_eq!(web, fw, "web/src/net/mesh.ts MESH_FIRMWARE_RELAYED vs gateway.rs RELAYED");
    }

    #[test]
    fn visitor_scope() {
        // Play arms pass.
        assert_eq!(visitor_arm(&brightness()), Ok(arm::SET_BRIGHTNESS));
        assert_eq!(visitor_arm(&[0xb2, 0x01, 0]), Ok(arm::SET_EFFECT));
        assert_eq!(visitor_arm(&[0xba, 0x01, 0]), Ok(arm::SET_UNIFORMS));
        assert_eq!(visitor_arm(&[0xba, 0x02, 0]), Ok(arm::SET_CROSSFADE));
        assert_eq!(visitor_arm(&[0xe2, 0x02, 0]), Ok(arm::BLEND_KEYPOINTS));
        assert_eq!(visitor_arm(&[0xea, 0x08, 0]), Ok(arm::LOAD_STORED_EFFECT));
        // submit_effect: the visitor's own (activate=1, deck=1), never a store write (store=1).
        assert_eq!(visitor_arm(&[0xaa, 0x01, 4, 0x18, 1, 0x20, 1]), Ok(arm::SUBMIT_EFFECT));
        assert_eq!(visitor_arm(&[0xaa, 0x01, 2, 0x28, 1]), Err(Refuse::NotAllowed(arm::SUBMIT_EFFECT)));
        assert_eq!(visitor_arm(&[0xaa, 0x01, 2, 0x28, 0]), Ok(arm::SUBMIT_EFFECT));
        // loop_control: resume only (action 5), with or without apply_at.
        assert_eq!(visitor_arm(&[0xca, 0x09, 2, 0x08, 5]), Ok(arm::LOOP_CONTROL));
        assert_eq!(visitor_arm(&[0xca, 0x09, 4, 0x08, 5, 0x20, 7]), Ok(arm::LOOP_CONTROL));
        for action in [1u8, 2, 3, 4] {
            assert_eq!(visitor_arm(&[0xca, 0x09, 2, 0x08, action]), Err(Refuse::NotAllowed(arm::LOOP_CONTROL)));
        }
        assert_eq!(visitor_arm(&[0xca, 0x09, 0]), Err(Refuse::NotAllowed(arm::LOOP_CONTROL)));
        // Owner arms the relay allows are not the visitor's: schedules, loops, the fx state.
        for a in [arm::SET_SCHEDULE, arm::DELETE_SCHEDULE, arm::SET_CLOCK_CONFIG, arm::SET_LOOP, arm::DELETE_LOOP, arm::SET_FX_STATE] {
            let mut f = Vec::new();
            let mut o = 0;
            let mut k = [0u8; 8];
            put_varint((u64::from(a) << 3) | 2, &mut k, &mut o).unwrap();
            f.extend_from_slice(&k[..o]);
            f.push(0);
            assert_eq!(visitor_arm(&f), Err(Refuse::NotAllowed(a)), "arm {a}");
        }
        // Rename, OTA, a malformed body.
        assert_eq!(visitor_arm(&[0xda, 0x01, 3, 0x0a, 1, b'x']), Err(Refuse::NotAllowed(27)));
        assert_eq!(visitor_arm(&[0xaa, 0x01, 2, 0x28]), Err(Refuse::Malformed));
        assert_eq!(visitor_arm(&[]), Err(Refuse::Malformed));
        // Everything in the visitor scope is on the relay allow-list too.
        for f in [brightness(), vec![0xb2, 0x01, 0], vec![0xca, 0x09, 2, 0x08, 5], vec![0xea, 0x08, 0]] {
            assert!(relay_arm(&f).is_ok());
        }
    }

    #[test]
    fn apply_at_is_added_once() {
        let mut out = [0u8; 32];
        let n = with_apply_at(&brightness(), 300_000, &mut out).unwrap();
        // field 2 varint 300000 = 0x10 0xe0 0xa7 0x12
        assert_eq!(&out[..n], &[0xfa, 0x01, 9, 0x0d, 0, 0, 0, 0x3f, 0x10, 0xe0, 0xa7, 0x12]);
        assert_eq!(client_arm(&out[..n]).unwrap().0, arm::SET_BRIGHTNESS);
        // Already scheduled: left alone.
        assert_eq!(with_apply_at(&out[..n].to_vec(), 5, &mut [0u8; 32]), None);
        // Not schedulable (blend_keypoints), or no room.
        assert_eq!(with_apply_at(&[0xe2, 0x02, 0], 5, &mut out), None);
        assert_eq!(with_apply_at(&brightness(), 5, &mut [0u8; 8]), None);
    }

    #[test]
    fn reply_and_status_roundtrip() {
        let r = ReplyMsg { op_id: 0xdead_beef, status: Status::Refused, arm: 27, code: 27 };
        let mut b = [0u8; 16];
        let n = r.encode(&mut b).unwrap();
        assert_eq!(ReplyMsg::decode(&b[..n]), Some(r));
        assert_eq!(ReplyMsg::decode(&b[..n - 1]), None);
        let s = StatusMsg { firmware: 7, uptime_s: 99, heap_free: 52_000, heap_min: 30_000, fps: 80, brightness: 128, sync: 2, time_err_us: 40, last_error: 27, last_error_op: 0x1234 };
        let mut b = [0u8; 32];
        let n = s.encode(&mut b).unwrap();
        assert_eq!(n, STATUS_LEN);
        assert_eq!(StatusMsg::decode(&b[..n]), Some(s));
        assert!(s.differs(&StatusMsg { brightness: 1, ..s }));
        assert!(!s.differs(&StatusMsg { uptime_s: 100, heap_free: 1, ..s }));
    }

    #[test]
    fn caps_roundtrip_and_a_longer_one_still_decodes() {
        let c = CapsMsg { fx_max: 4096, ipv4: [10, 42, 0, 16] };
        let mut b = [0u8; 16];
        let n = c.encode(&mut b).unwrap();
        assert_eq!(n, CapsMsg::MAX_LEN);
        assert_eq!(CapsMsg::decode(&b[..n]), Some(c));
        assert_eq!(c.host(), Some([10, 42, 0, 16]));
        // A later version's appended fields are ignored; a short or other-tagged one is not caps.
        assert_eq!(CapsMsg::decode(&b[..n + 3]), Some(c));
        // The first version's five bytes: no address (an older gateway reads just those).
        let old = CapsMsg::decode(&b[..CapsMsg::LEN]).unwrap();
        assert_eq!((old.fx_max, old.host()), (4096, None));
        assert_eq!(CapsMsg::decode(&b[..CapsMsg::LEN - 1]), None);
        assert_eq!(StatusMsg::decode(&b[..n]), None);
        let mut f = Fanout::<4>::new();
        f.on_caps(1, 7, c);
        assert_eq!(f.member(2, 7).and_then(|m| m.caps), Some(c));
    }

    #[test]
    fn op_completes_on_every_answer_or_times_out() {
        let mut f = Fanout::<4>::new();
        f.touch(0, 2);
        f.touch(0, 3);
        f.touch(0, 1); // the gateway itself (never expected)
        assert_eq!(f.begin(100, 0, 7, 31, &Targets::All, 2_000_000, 1), 2);
        f.on_reply(5_100, 2, &ReplyMsg { op_id: 7, status: Status::Ok, arm: 31, code: 0 });
        assert!(f.take_done().is_none());
        f.on_reply(9_100, 3, &ReplyMsg { op_id: 7, status: Status::Refused, arm: 31, code: 31 });
        let r = f.take_done().unwrap();
        assert!(r.complete);
        assert_eq!((r.n, &r.status[..2], r.latency_ms[0], r.latency_ms[1]), (2, &[Status::Ok, Status::Refused][..], 5, 9));
        // An ejected member drops out at once.
        f.touch(200, 9);
        assert_eq!(f.live(300).filter(|m| m.node == 9).count(), 1);
        f.forget(300, 9);
        assert_eq!(f.live(300).filter(|m| m.node == 9).count(), 0);
        // What it sent before it left (a queued advert, a relayed status) does not list it
        // again; once GONE_US has passed, being heard does (it was added back).
        assert!(f.touch(310, 9).is_none());
        f.on_status(320, 9, StatusMsg::default());
        assert_eq!(f.live(400).filter(|m| m.node == 9).count(), 0);
        assert!(f.touch(300 + GONE_US, 9).is_some());
        assert_eq!(f.live(300 + GONE_US).filter(|m| m.node == 9).count(), 1);
        f.forget(300 + GONE_US, 9);
        // A stale member drops out of "all"; a timeout reports the silent one missing.
        assert_eq!(f.begin(MEMBER_STALE_US + 10_000, 0, 8, 31, &Targets::All, 1_000, 1), 0);
        assert!(f.take_done().unwrap().complete);
        assert_eq!(f.begin(0, 1, 9, 22, &Targets::nodes(&[2, 3]).unwrap(), 1_000, 1), 2);
        f.on_reply(500, 3, &ReplyMsg { op_id: 9, status: Status::Ok, arm: 22, code: 0 });
        f.poll(999);
        assert!(f.take_done().is_none());
        f.poll(1_000);
        let r = f.take_done().unwrap();
        assert!(!r.complete);
        assert_eq!(&r.status[..2], &[Status::Missing, Status::Ok]);
        assert_eq!(f.stats.timed_out, 1);
        // A reply nobody waits for.
        f.on_reply(2_000, 3, &ReplyMsg { op_id: 99, status: Status::Ok, arm: 0, code: 0 });
        assert_eq!(f.stats.stray_replies, 1);
    }

    #[test]
    fn full_tables_keep_the_newest() {
        let mut f = Fanout::<2>::new();
        f.touch(10, 2);
        f.touch(20, 3);
        f.touch(30, 4); // evicts 2 (oldest)
        let ids: Vec<_> = f.members.iter().flatten().map(|m| m.node).collect();
        assert!(ids.contains(&3) && ids.contains(&4) && !ids.contains(&2));
        for op in 0..OPS as u32 + 1 {
            f.begin(op as i64, 0, op, 1, &Targets::All, 1_000_000, 1);
        }
        assert_eq!((f.stats.evicted, f.pending()), (1, OPS));
        assert_eq!(f.take_done().unwrap().op_id, 0);
    }

    fn ok(f: &mut Fanout<4>, t: i64, from: NodeId, op: u32) {
        f.on_reply(t, from, &ReplyMsg { op_id: op, status: Status::Ok, arm: 23, code: 0 });
    }

    /// ctrldrop C11: a member that said it is leaving (an update) is not waited for from then
    /// on, but every result still reports it missing (a commit it did not get is not claimed
    /// as delivered). Heard again (after the guard), it counts again.
    #[test]
    fn a_leaving_member_is_reported_missing_and_not_waited_for() {
        let mut f = Fanout::<4>::new();
        f.touch(0, 2);
        f.touch(0, 3);
        assert_eq!(f.begin(1_000, 0, 1, 23, &Targets::All, 2_000_000, 1), 2);
        // 3 leaves while op 1 waits for both: op 1 still waits for 2, not for 3.
        f.leaving(1_500, 3);
        assert!(f.is_away(3) && f.take_done().is_none());
        ok(&mut f, 2_000, 2, 1);
        let r = f.take_done().expect("settled on 2's answer, not after the timeout");
        assert!(!r.complete);
        assert_eq!((r.n, &r.status[..2]), (2, &[Status::Ok, Status::Missing][..]));
        // A new operation lists it (missing) but waits only for 2.
        assert_eq!(f.begin(3_000, 0, 2, 23, &Targets::All, 2_000_000, 1), 1);
        // A pending operation whose only unanswered member leaves finishes at once.
        f.touch(3_100, 4);
        assert_eq!(f.begin(3_200, 0, 3, 23, &Targets::nodes(&[2, 4]).unwrap(), 2_000_000, 1), 2);
        ok(&mut f, 3_300, 2, 2);
        ok(&mut f, 3_300, 2, 3);
        f.leaving(3_400, 4);
        let done: Vec<_> = core::iter::from_fn(|| f.take_done()).map(|r| (r.op_id, r.complete)).collect();
        assert_eq!(done, vec![(2, false), (3, false)]);
        assert_eq!(f.pending(), 0, "no slot held for an away member");
        // Only away targets: finished at once, holds no slot.
        assert_eq!(f.begin(3_500, 0, 4, 23, &Targets::nodes(&[3, 4]).unwrap(), 2_000_000, 1), 0);
        let r = f.take_done().unwrap();
        assert_eq!((r.op_id, r.complete, &r.status[..2]), (4, false, &[Status::Missing, Status::Missing][..]));
        // What was still on its way from 3 (its last status) does not bring it back...
        f.on_status(1_500 + LEADING, 3, StatusMsg::default());
        assert!(f.is_away(3));
        // ...its first status after the restart does.
        f.on_status(1_500 + LEAVING_GUARD_US, 3, StatusMsg::default());
        assert!(!f.is_away(3));
        assert_eq!(f.begin(1_600 + LEAVING_GUARD_US, 0, 5, 23, &Targets::nodes(&[2, 3]).unwrap(), 2_000_000, 1), 2);
        ok(&mut f, 1_700 + LEAVING_GUARD_US, 2, 5);
        ok(&mut f, 1_700 + LEAVING_GUARD_US, 3, 5);
        assert!(f.take_done().unwrap().complete);
        assert_eq!((f.stats.leaving, f.away().count()), (2, 1));
    }

    /// ctrldrop C11 on hardware: an update keeps a member off the air for a minute, past
    /// MEMBER_STALE_US. A commit sent then must still say it missed it (main dropped it from
    /// the targets after 30 s and reported such commits complete); a member that was not
    /// away just goes stale as before, and an away one after AWAY_LISTED_US.
    #[test]
    fn an_away_member_stays_a_missing_target_past_the_stale_window() {
        let mut f = Fanout::<4>::new();
        f.touch(0, 2);
        f.touch(0, 3);
        f.touch(0, 4);
        f.leaving(100, 3);
        let t = MEMBER_STALE_US + 1_000;
        f.touch(t - 1, 2);
        assert_eq!(f.begin(t, 0, 1, 23, &Targets::All, 2_000_000, 1), 1, "waits for 2 only");
        ok(&mut f, t + 10, 2, 1);
        let r = f.take_done().unwrap();
        assert_eq!((r.complete, r.n, &r.nodes[..2], &r.status[..2]), (false, 2, &[2, 3][..], &[Status::Ok, Status::Missing][..]));
        // Long gone: no target any more (the app no longer lists it either).
        let t = AWAY_LISTED_US + 1_000;
        f.touch(t - 1, 2);
        assert_eq!(f.begin(t, 0, 2, 23, &Targets::All, 2_000_000, 1), 1);
        ok(&mut f, t + 10, 2, 2);
        let r = f.take_done().unwrap();
        assert_eq!((r.complete, r.n), (true, 1));
    }

    /// One answer can finish three operations (the stack credits the covered ones), more than
    /// the results queue holds: the one that finds it full stays open, answered, and is
    /// finished as complete once the device has taken a result; none is lost, none timed out.
    #[test]
    fn an_answer_into_a_full_results_queue_waits_for_room() {
        let mut f = Fanout::<4>::new();
        f.touch(0, 2);
        for op in [1u32, 2, 3] {
            f.begin(0, 0, op, 23, &Targets::All, 3_000_000, 1);
        }
        let ok = |op| ReplyMsg { op_id: op, status: Status::Ok, arm: 0, code: 0 };
        f.on_reply(10_000, 2, &ok(3));
        f.on_reply(10_000, 2, &ok(1));
        f.on_reply(10_000, 2, &ok(2));
        assert!(f.is_open(2), "no room: still open");
        assert_eq!(f.awaiting(), 0, "but waiting for nobody");
        f.poll(20_000);
        let mut got = vec![f.take_done().unwrap().op_id, f.take_done().unwrap().op_id];
        f.poll(30_000);
        let r = f.take_done().unwrap();
        assert!(r.complete && r.status[0] == Status::Ok);
        got.push(r.op_id);
        assert_eq!(got, [3, 1, 2]);
        assert_eq!((f.stats.complete, f.stats.timed_out), (3, 0));
    }

    /// A results queue nobody drains (the firmware takes one result per loop whether or not an app
    /// is connected, so this is the worst case, not the usual one): answered operations held
    /// for room never exceed the OPS slots, a new control always gets a slot (the oldest is
    /// finished early, as before), a held one is finished at its deadline at the latest (as
    /// complete, into the full queue as before), and none is ever counted timed out.
    #[test]
    fn a_results_queue_never_drained_holds_at_most_ops_and_never_blocks_a_control() {
        let mut f = Fanout::<4>::new();
        f.touch(0, 2);
        for op in 0..12u32 {
            let t = i64::from(op) * 100_000;
            assert_eq!(f.begin(t, 1, op, 23, &Targets::All, 3_000_000, 1), 1, "op {op} gets a slot");
            ok(&mut f, t + 10_000, 2, op);
            f.poll(t + 20_000);
            assert!(f.pending() <= OPS);
        }
        f.poll(10_000_000);
        assert_eq!(f.stats.timed_out, 0, "held answered ones are not timed out");
        let got: Vec<u32> = (0..10).filter_map(|k| {
            f.poll(10_000_000 + k);
            f.take_done().map(|r| r.op_id)
        }).collect();
        assert_eq!(f.pending(), 0, "none held past its deadline");
        // Nobody drained: the queue keeps the last two finished (which two depends on slot
        // order), as before.
        assert_eq!(got.len(), 2, "{got:?}");
    }

    /// ctrldrop C11 on hardware: the timeout that counts a member silent settled the two
    /// commits behind it in the same poll, three results for a queue of DONE (2): the oldest
    /// was lost and the app never heard back about it. Settling waits for room instead.
    #[test]
    fn settling_never_loses_a_result_to_a_full_results_queue() {
        let mut f = Fanout::<4>::new();
        f.touch(0, 2);
        f.touch(0, 3);
        let mut got = Vec::new();
        let drain = |f: &mut Fanout<4>| core::iter::from_fn(|| f.take_done()).map(|r| r.op_id).collect::<Vec<_>>();
        // 3 loses power. One commit a second, each waits 3 s: three pending when the second
        // miss counts it away.
        for op in 0..6u32 {
            let t = i64::from(op) * 1_000_000;
            f.poll(t);
            got.extend(drain(&mut f));
            f.begin(t, 0, op, 23, &Targets::All, 3_000_000, 1);
            ok(&mut f, t + 50_000, 2, op);
            if f.is_away(3) {
                break;
            }
        }
        // The device takes one result per poll here (the worst case), never all at once.
        for k in 0..10 {
            f.poll(6_000_000 + k);
            got.extend(f.take_done().map(|r| r.op_id));
        }
        got.extend(drain(&mut f));
        got.sort_unstable();
        let sent: Vec<u32> = (0..f.stats.ops).map(|o| o as u32).collect();
        assert!(f.is_away(3));
        assert_eq!(got, sent, "every commit answered once");
        assert_eq!(f.pending(), 0);
    }

    const LEADING: i64 = 500_000;

    /// ctrldrop C11: a member that goes silent without a word (a power cut) is counted away
    /// after SILENT_MISSES awaited operations it let time out unheard; then operations stop
    /// waiting for it. A group's timeouts count for nothing (members outside it never answer).
    #[test]
    fn a_silent_member_is_counted_away_after_bounded_misses() {
        let mut f = Fanout::<4>::new();
        f.touch(0, 2);
        f.touch(0, 3);
        let mut t = 10;
        for op in 0..u32::from(SILENT_MISSES) {
            assert!(!f.is_away(3), "op {op}");
            assert_eq!(f.begin(t, 0, op, 23, &Targets::All, 1_000, 1), 2);
            ok(&mut f, t + 100, 2, op);
            f.poll(t + 1_000);
            let r = f.take_done().unwrap();
            assert_eq!((r.complete, &r.status[..2]), (false, &[Status::Ok, Status::Missing][..]));
            t += 2_000;
        }
        assert!(f.is_away(3));
        assert_eq!(f.stats.silent, 1);
        assert_eq!(f.begin(t, 0, 9, 23, &Targets::All, 1_000, 1), 1);
        ok(&mut f, t + 100, 2, 9);
        assert!(!f.take_done().unwrap().complete, "settled at 2's answer, 3 reported missing");
        // Heard again (any message): waited for again.
        f.on_status(t + 200, 3, StatusMsg::default());
        assert!(!f.is_away(3));
        assert_eq!(f.begin(t + 300, 0, 10, 23, &Targets::All, 1_000, 1), 2);
        f.poll(t + 1_300);
        f.take_done();
        // A member that was heard during the operation (it is there, its answer was lost) is
        // not counted silent; nor is anyone missing a group's operation.
        let mut f = Fanout::<4>::new();
        f.touch(0, 2);
        f.touch(0, 3);
        for op in 0..10u32 {
            let t = 10 + i64::from(op) * 2_000;
            f.begin(t, 0, op, 23, &Targets::Group(5), 1_000, 1);
            if op % 2 == 0 {
                f.begin(t, 0, 100 + op, 23, &Targets::All, 1_000, 1);
                f.touch(t + 500, 3);
            }
            f.touch(t + 500, 2);
            f.poll(t + 1_000);
            while f.take_done().is_some() {}
        }
        assert!(!f.is_away(2) && !f.is_away(3));
        assert_eq!(f.stats.silent, 0);
    }
}
