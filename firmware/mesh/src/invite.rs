//! Invitations (docs/design/mesh-discovery-invite.md §6): the mesh, not the phone, asks a
//! nearby lamp X to join.
//!
//! 1. The app signs an invite with the admin key: `"SMinvit1" ‖ mesh_id ‖ channel ‖ mode ‖
//!    target ‖ key_hash ‖ nonce ‖ not_after`. The nonce is one of X's own recent beacon or
//!    hello nonces (from the gateway's Nearby list), so an invite cannot be replayed later or
//!    to another lamp.
//! 2. The gateway sends it to every member as an admin command ([`InviteCmd`], under the
//!    admin session's MAC). For members it is an `Admit` of X's key hash, so X's join is
//!    admitted wherever it lands.
//! 3. Every member (the gateway included) that hears X delivers it as a plain frame
//!    ([`Invite`], `T_INVITE`): the command plus the mesh's id, channel, mode and admin key.
//!    Members do not verify the ECDSA signature (they carry only what the session MAC'd); X
//!    does, before it acts.
//!    The gateway repeats the command ([`Inviting`]) until X is a member or the invite has run
//!    out: a member that missed it gets it then, and each repeat earns X another round of
//!    tries from the members that had it. Nothing is applied twice: members carry an invite
//!    once per nonce, and X takes one only while it is in no mesh.
//! 4. X decides ([`Decide`]): a lamp in a mesh refuses any other mesh's invite; a lamp in no
//!    mesh accepts during its pairing window (power-on + 10 min, or after a confirmation),
//!    and otherwise holds it for a confirmation (`MESH CONFIRM`, a touch or button) for 60 s.
//!    Accepted, X provisions with the mesh id and admin key and joins through the existing
//!    `JoinRequest`/`JoinAccept` exchange (admitted by step 2).

use crate::backhaul::NodeId;
use crate::codec::{R, W};
use crate::crypto::{p256_verify_parts, KeyHash, PublicKey};
use crate::membership::Mode;

/// The plain invite frame (epoch 0, never flooded): a member to X.
pub const T_INVITE: u8 = 0x06;
/// The admin command (`MEMBERSHIP` port, admin framing).
pub const T_INVITE_CMD: u8 = 0x16;
/// The signature's domain.
pub const DOMAIN: &[u8; 8] = b"SMinvit1";
/// A lamp in no mesh accepts an invite this long after power-on (desk D-911), and this long
/// after a confirmation.
pub const PAIRING_WINDOW_US: i64 = 600_000_000;
/// Outside the window, a held invite waits this long for a confirmation.
pub const CONFIRM_US: i64 = 60_000_000;
/// A member delivers each invite this many times, this far apart (plain frames are not
/// ACKed); it stops once X is a member.
pub const DELIVER_TRIES: u8 = 3;
pub const DELIVER_EVERY_US: i64 = 1_000_000;
/// How many of those a repeat of the command earns.
pub const REPEAT_TRIES: u8 = 2;
/// How long a gateway keeps inviting (the app then offers to try again). The invite names a
/// nonce X honours for 3 to 4 minutes, and X holds one for a touch for [`CONFIRM_US`].
pub const INVITE_FOR_US: i64 = 90_000_000;
/// The gaps between a gateway's sends of one invite (ms, each jittered by a quarter); the last
/// one repeats. The first is soon: a member that missed the command answers nothing.
pub const INVITE_GAPS_MS: [u32; 5] = [600, 1_500, 4_000, 6_000, 10_000];
/// Invites a gateway keeps going at once.
pub const INVITING: usize = 2;
/// A member delivers only to a lamp it heard this recently.
pub const HEARD_US: i64 = 120_000_000;

/// A target reachable on Wi-Fi: its hello heard within three hello periods. Older than that
/// it may have left the channel (or Wi-Fi range) and be heard only by its BLE beacon; an
/// invite sent over the air to a stale hearing goes nowhere, so a link carries it instead.
pub const WIFI_REACH_US: i64 = 3 * crate::discovery::HELLO_EVERY_US;

/// What the admin signs and the gateway sends to members.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct InviteCmd {
    pub target: NodeId,
    pub key_hash: KeyHash,
    pub nonce: u32,
    /// Mesh seconds after which members stop delivering it.
    pub not_after: u32,
    pub sig: [u8; 64],
}

impl InviteCmd {
    pub const LEN: usize = 1 + 2 + 8 + 4 + 4 + 64;

    pub fn write(&self, w: &mut W<'_>) {
        w.u16(self.target).put(&self.key_hash).u32(self.nonce).u32(self.not_after).put(&self.sig);
    }

    pub fn read(r: &mut R<'_>) -> Option<InviteCmd> {
        Some(InviteCmd { target: r.u16()?, key_hash: r.arr()?, nonce: r.u32()?, not_after: r.u32()?, sig: r.arr()? })
    }
}

/// The signed bytes (without the domain), shared by the app, [`sign`] and [`Invite::verify`].
pub fn signed(mesh_id: u32, channel: u8, mode: Mode, c: &InviteCmd) -> [u8; 24] {
    let mut b = [0u8; 24];
    let mut w = W::new(&mut b);
    w.u32(mesh_id).u8(channel).u8(mode as u8).u16(c.target).put(&c.key_hash).u32(c.nonce).u32(c.not_after);
    let _ = w.done();
    b
}

/// The plain frame a member sends X.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Invite {
    pub mesh_id: u32,
    pub channel: u8,
    pub mode: Mode,
    pub admin_key: PublicKey,
    pub cmd: InviteCmd,
}

impl Invite {
    pub const LEN: usize = 1 + 4 + 1 + 1 + 65 + InviteCmd::LEN - 1;

    pub fn encode(&self, out: &mut [u8]) -> Option<usize> {
        let mut w = W::new(out);
        w.u8(T_INVITE).u32(self.mesh_id).u8(self.channel).u8(self.mode as u8).put(&self.admin_key);
        self.cmd.write(&mut w);
        w.done()
    }

    pub fn decode(b: &[u8]) -> Option<Invite> {
        let mut r = R::new(b);
        (r.u8()? == T_INVITE).then_some(())?;
        let i = Invite { mesh_id: r.u32()?, channel: r.u8()?, mode: Mode::from_u8(r.u8()?)?, admin_key: r.arr()?, cmd: InviteCmd::read(&mut r)? };
        r.end()?;
        Some(i)
    }

    /// The admin's signature over it (ECDSA P-256: ~10 ms with the C6's ECC accelerator, so
    /// firmware runs it as a crypto job, never on the render path).
    pub fn verify(&self) -> bool {
        let m = signed(self.mesh_id, self.channel, self.mode, &self.cmd);
        p256_verify_parts(&self.admin_key, &[DOMAIN, &m], &self.cmd.sig)
    }
}

/// What X did with an invite.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Decide {
    /// Not for this lamp (another target, or another lamp's key).
    NotMine,
    /// For this lamp but stale (its nonce is not one this lamp gave out recently).
    Stale,
    /// From the mesh this lamp is already in.
    Already,
    /// From another mesh: a lamp in a mesh is never adopted (§6.4).
    Foreign,
    /// A lamp that requires a confirmation, outside its pairing window: held for one.
    Held,
    /// To verify, then accept.
    Verify,
}

/// X's invite state (design §6.3-6.4).
#[derive(Clone, Copy, Debug, Default)]
pub struct InviteRx {
    /// Require a physical confirmation outside the pairing window (opt-in). Off by default:
    /// a lamp in no mesh takes its first valid invite at any time (owner decision D-911).
    pub require_confirm: bool,
    /// The pairing window ends here (firmware: power-on + 10 min; a confirmation extends it).
    /// Only consulted when `require_confirm` is set.
    pub window_until_us: i64,
    /// An invite outside the window, waiting for a confirmation until `.1`.
    pub held: Option<(Invite, i64)>,
    pub stats: InviteStats,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct InviteStats {
    pub heard: u32,
    pub not_mine: u32,
    pub stale: u32,
    pub foreign: u32,
    pub held: u32,
    pub confirmed: u32,
    pub bad_sig: u32,
    pub accepted: u32,
    /// Member side: invites delivered (frames sent) and commands carried.
    pub carried: u32,
    pub delivered: u32,
    /// Gateway side: commands sent again.
    pub repeated: u32,
}

impl InviteRx {
    /// Classify an invite for this lamp (`me`, `key_hash`, `honours`: its recent nonces;
    /// `mine`: the mesh id and admin key it is in, if any).
    pub fn decide(&mut self, now_us: i64, inv: &Invite, me: NodeId, key_hash: &KeyHash, honours: impl Fn(u32) -> bool, mine: Option<(u32, Option<PublicKey>)>) -> Decide {
        self.stats.heard += 1;
        let d = if inv.cmd.target != me || &inv.cmd.key_hash != key_hash {
            Decide::NotMine
        } else if let Some((mesh_id, admin)) = mine {
            if mesh_id == inv.mesh_id && admin == Some(inv.admin_key) {
                Decide::Already
            } else {
                Decide::Foreign
            }
        } else if !honours(inv.cmd.nonce) {
            Decide::Stale
        } else if self.invitable(now_us) {
            Decide::Verify
        } else {
            self.held = Some((*inv, now_us + CONFIRM_US));
            Decide::Held
        };
        match d {
            Decide::NotMine => self.stats.not_mine += 1,
            Decide::Stale => self.stats.stale += 1,
            Decide::Foreign => self.stats.foreign += 1,
            Decide::Held => self.stats.held += 1,
            _ => {}
        }
        d
    }

    /// Whether a lamp in no mesh takes an invite now: always (D-911), or, when it requires a
    /// confirmation, inside its pairing window.
    pub fn invitable(&self, now_us: i64) -> bool {
        !self.require_confirm || now_us < self.window_until_us
    }

    /// A physical confirmation (touch, button, `MESH CONFIRM`): the pairing window opens for
    /// another 10 minutes, and a held invite (still in time) goes to verification.
    pub fn confirm(&mut self, now_us: i64) -> Option<Invite> {
        self.window_until_us = now_us + PAIRING_WINDOW_US;
        self.stats.confirmed += 1;
        self.held.take().filter(|&(_, until)| now_us < until).map(|(i, _)| i)
    }
}

fn ms(us: i64) -> u32 {
    (us / 1000) as u32
}

/// How an invite this gateway sent goes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum InviteState {
    /// Still asking.
    Asking = 1,
    /// X is a member: its sealed frames arrive.
    Joined = 2,
    /// Not in time, or the app that asked is gone.
    GaveUp = 3,
    /// X did not join before the nonce it names got too old ([`crate::nearby::NONCE_OLD_US`]):
    /// X may refuse it, and would tell nobody. Not repeated: the app signs a new one with X's
    /// nonce of now.
    Expired = 4,
}

/// An invite a gateway keeps sending until X joined ([`crate::stack::MeshStack`] `invite`).
/// Times are ms of the local clock, wrapping.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Inviting {
    pub target: NodeId,
    pub conn: u8,
    /// Sends so far (saturating).
    pub sends: u8,
    pub state: InviteState,
    /// How old its nonce was when it was sent (s).
    pub nonce_s: u8,
    /// X was listed as being in no mesh: its entry in the gateway's session is from before it
    /// left, and says nothing until X answers the grant anew (#2715).
    pub old_entry: bool,
    pub since_ms: u32,
    pub next_ms: u32,
}

impl Inviting {
    pub fn new(target: NodeId, conn: usize, nonce_s: u8, now_us: i64, rnd: u32) -> Inviting {
        let now = ms(now_us);
        let mut i = Inviting { target, conn: conn as u8, sends: 0, state: InviteState::Asking, nonce_s, old_entry: false, since_ms: now, next_ms: now };
        i.sent(now_us, rnd);
        i
    }

    /// Count a send and set the time of the next.
    pub fn sent(&mut self, now_us: i64, rnd: u32) {
        let gap = INVITE_GAPS_MS[(self.sends as usize).min(INVITE_GAPS_MS.len() - 1)];
        self.sends = self.sends.saturating_add(1);
        self.next_ms = ms(now_us).wrapping_add(gap - gap / 4 + rnd % (gap / 2));
    }

    pub fn age_ms(&self, now_us: i64) -> u32 {
        ms(now_us).wrapping_sub(self.since_ms)
    }

    pub fn due(&self, now_us: i64) -> bool {
        ms(now_us).wrapping_sub(self.next_ms) as i32 >= 0
    }
}

/// A member's delivery of one invite command to X.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Delivery {
    pub cmd: InviteCmd,
    pub tries: u8,
    /// When the command last came, and the next try (ms of the local clock, wrapping).
    since_ms: u32,
    next_ms: u32,
    /// Its tries went over a BLE link to the target (the air's tries may have gone to a
    /// stale hearing: a link earns a fresh set).
    pub over_link: bool,
}

impl Delivery {
    pub fn new(cmd: InviteCmd, now_us: i64, jitter_us: i64) -> Delivery {
        Delivery { cmd, tries: 0, since_ms: ms(now_us), next_ms: ms(now_us + jitter_us), over_link: false }
    }

    /// Whether to send now (and count it).
    pub fn due(&mut self, now_us: i64) -> bool {
        if self.tries >= DELIVER_TRIES || (ms(now_us).wrapping_sub(self.next_ms) as i32) < 0 {
            return false;
        }
        self.tries += 1;
        self.next_ms = ms(now_us + DELIVER_EVERY_US);
        true
    }

    pub fn done(&self) -> bool {
        self.tries >= DELIVER_TRIES
    }

    /// The gateway repeated the command: X is no member yet. Once its tries are used up, a few
    /// more, over the air or a new link. It may be the app's next invite with the same nonce, so
    /// it is carried for its full time again.
    pub fn repeat(&mut self, now_us: i64, jitter_us: i64) {
        self.since_ms = ms(now_us);
        if self.done() {
            self.tries = DELIVER_TRIES - REPEAT_TRIES;
            self.over_link = false;
            self.next_ms = ms(now_us + jitter_us);
        }
    }

    /// Whether it is still worth carrying: before its end (mesh seconds; the app may give none),
    /// and while the gateway may still be asking. Trying again in the app starts a new one.
    pub fn live(&self, now_us: i64, mesh_s: u32) -> bool {
        (self.cmd.not_after == 0 || mesh_s <= self.cmd.not_after) && (ms(now_us).wrapping_sub(self.since_ms) as i64) * 1000 < INVITE_FOR_US
    }

    /// Whether something heard at `last_us` came after the command: a lamp that was a member
    /// until a moment ago (removed, then invited again) is still among the neighbours.
    pub fn heard_since(&self, now_us: i64, last_us: i64) -> bool {
        now_us - last_us < ms(now_us).wrapping_sub(self.since_ms) as i64 * 1000
    }

    /// A link to the target is up: send over it, with a fresh set of tries once.
    pub fn link_up(&mut self, now_us: i64) {
        if !self.over_link {
            self.over_link = true;
            self.tries = 0;
            self.next_ms = ms(now_us);
        }
    }

    /// Still worth a BLE link: its tries not yet all made over one (whatever the air's
    /// tries did; a link that closed early, a discovery link, leaves some to make).
    pub fn wants_link(&self) -> bool {
        !(self.over_link && self.done())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::host_keys::AdminSigner;

    fn signed_invite(admin: &AdminSigner, mesh_id: u32, target: NodeId, key_hash: KeyHash, nonce: u32) -> Invite {
        let mut cmd = InviteCmd { target, key_hash, nonce, not_after: 900, sig: [0; 64] };
        let m = signed(mesh_id, 6, Mode::Closed, &cmd);
        let mut msg = [0u8; 32];
        msg[..8].copy_from_slice(DOMAIN);
        msg[8..].copy_from_slice(&m);
        cmd.sig = admin.sign(&msg);
        Invite { mesh_id, channel: 6, mode: Mode::Closed, admin_key: admin.public(), cmd }
    }

    #[test]
    fn codec_and_signature() {
        let admin = AdminSigner::from_secret(&[7; 16], 0x51);
        let inv = signed_invite(&admin, 0x51, 0x1234, [9; 8], 77);
        let mut b = [0u8; 200];
        let n = inv.encode(&mut b).unwrap();
        assert_eq!(n, Invite::LEN);
        assert!(n <= crate::stack::PLAIN_MAX, "a plain frame");
        assert_eq!(Invite::decode(&b[..n]), Some(inv));
        assert_eq!(Invite::decode(&b[..n - 1]), None);
        assert!(inv.verify());
        // Any change a deliverer could make breaks it: target, mesh, channel, key, nonce.
        for bad in [
            Invite { cmd: InviteCmd { target: 0x1235, ..inv.cmd }, ..inv },
            Invite { mesh_id: 0x52, ..inv },
            Invite { channel: 1, ..inv },
            Invite { mode: Mode::Open, ..inv },
            Invite { cmd: InviteCmd { nonce: 78, ..inv.cmd }, ..inv },
            Invite { admin_key: AdminSigner::from_secret(&[8; 16], 0x51).public(), ..inv },
        ] {
            assert!(!bad.verify(), "{bad:?}");
        }
    }

    /// The signed bytes, as web/tests/meshInvite.test.ts signs them (the cross-language golden).
    #[test]
    fn signed_bytes_golden() {
        let c = InviteCmd { target: 0x1234, key_hash: [0xab; 8], nonce: 0x0102_0304, not_after: 0x0a0b_0c0d, sig: [0; 64] };
        let b = signed(0x1122_3344, 6, Mode::Closed, &c);
        let hex: String = b.iter().map(|x| format!("{x:02x}")).collect();
        assert_eq!(hex, "1122334406011234abababababababab010203040a0b0c0d");
    }

    #[test]
    fn x_decides_by_window_mesh_and_nonce() {
        let admin = AdminSigner::from_secret(&[7; 16], 0x51);
        let inv = signed_invite(&admin, 0x51, 0x1234, [9; 8], 77);
        let honours = |n: u32| n == 77;
        // D-911: by default a lamp in no mesh takes its first invite at any time.
        let mut any = InviteRx::default();
        assert_eq!(any.decide(1_000_000_000_000, &inv, 0x1234, &[9; 8], honours, None), Decide::Verify);
        // A lamp that requires a confirmation (opt-in) decides by its window.
        let mut x = InviteRx { require_confirm: true, window_until_us: 1_000, ..InviteRx::default() };
        assert_eq!(x.decide(10, &inv, 0x1234, &[9; 8], honours, None), Decide::Verify);
        assert_eq!(x.decide(10, &inv, 0x1235, &[9; 8], honours, None), Decide::NotMine);
        assert_eq!(x.decide(10, &inv, 0x1234, &[8; 8], honours, None), Decide::NotMine);
        assert_eq!(x.decide(10, &inv, 0x1234, &[9; 8], |n| n == 78, None), Decide::Stale);
        // In a mesh: its own mesh is "already"; any other is refused, window or not.
        assert_eq!(x.decide(10, &inv, 0x1234, &[9; 8], honours, Some((0x51, Some(admin.public())))), Decide::Already);
        assert_eq!(x.decide(10, &inv, 0x1234, &[9; 8], honours, Some((0x99, Some([4; 65])))), Decide::Foreign);
        assert_eq!(x.decide(10, &inv, 0x1234, &[9; 8], honours, Some((0x51, Some([4; 65])))), Decide::Foreign, "same id, other admin");
        // Outside the window: held; a confirmation in time releases it, a late one does not.
        assert_eq!(x.decide(2_000, &inv, 0x1234, &[9; 8], honours, None), Decide::Held);
        assert_eq!(x.confirm(2_000 + CONFIRM_US - 1), Some(inv));
        assert!(x.window_until_us > 2_000 + CONFIRM_US);
        let mut y = InviteRx { require_confirm: true, ..InviteRx::default() };
        assert_eq!(y.decide(5, &inv, 0x1234, &[9; 8], honours, None), Decide::Held);
        assert_eq!(y.confirm(5 + CONFIRM_US), None);
        assert_eq!((y.stats.held, y.stats.confirmed), (1, 1));
    }

    #[test]
    fn delivery_is_bounded() {
        let cmd = InviteCmd { target: 1, key_hash: [0; 8], nonce: 1, not_after: 0, sig: [0; 64] };
        let j = 300_000;
        let mut d = Delivery::new(cmd, 0, j);
        assert!(!d.due(j - 1_000));
        assert!(d.due(j));
        assert!(!d.due(j + 1_000));
        // Repeated while it still has tries: nothing extra.
        d.repeat(j + 1_000, 0);
        assert!(!d.due(j + 2_000));
        assert!(d.due(j + DELIVER_EVERY_US));
        assert!(d.due(j + 2 * DELIVER_EVERY_US));
        assert!(!d.due(j + 9 * DELIVER_EVERY_US));
        assert!(d.done());
        // Repeated after that: two more.
        let t = 20_000_000;
        d.repeat(t, j);
        assert!(!d.due(t));
        assert_eq!((0..100).filter(|k| d.due(t + j + k * 100_000)).count(), REPEAT_TRIES as usize);
        // Carried for its full time from the last command on (#2715).
        assert!(d.live(t + INVITE_FOR_US - 1_000, 0) && !d.live(t + INVITE_FOR_US, 0));
        // Only what is heard after the last command counts as the lamp having joined.
        assert!(!d.heard_since(t + 5_000_000, t - 1_000));
        assert!(d.heard_since(t + 5_000_000, t + 1_000_000));
    }

    #[test]
    fn a_gateway_spaces_its_repeats() {
        let mut i = Inviting::new(7, 0, 0, 0, 0);
        let (mut t, mut at) = (0i64, vec![]);
        while t < INVITE_FOR_US {
            if i.due(t) {
                at.push(t);
                i.sent(t, ((t / 1000) as u32).wrapping_mul(2_654_435));
            }
            t += 10_000;
        }
        assert!((9..=13).contains(&at.len()), "{at:?}");
        assert!(at[0] <= 750_000 && at.windows(2).skip(4).all(|w| (7_400_000..=12_600_000).contains(&(w[1] - w[0]))), "{at:?}");
    }

    /// Tries spent over the air (a stale hearing) still leave a link its own set.
    #[test]
    fn a_link_gets_its_own_tries() {
        let cmd = InviteCmd { target: 1, key_hash: [0; 8], nonce: 1, not_after: 0, sig: [0; 64] };
        let mut d = Delivery::new(cmd, 0, 0);
        for k in 0..DELIVER_TRIES as i64 {
            assert!(d.due(k * DELIVER_EVERY_US));
        }
        assert!(d.done() && d.wants_link(), "air tries done; a link still wanted");
        let t = 10 * DELIVER_EVERY_US;
        d.link_up(t);
        assert!(d.due(t), "at once over the link");
        d.link_up(t + 1);
        assert!(!d.due(t + 1), "one fresh set only");
        assert!(d.wants_link(), "a link that closes early leaves tries to make");
        assert!(d.due(t + DELIVER_EVERY_US) && d.due(t + 2 * DELIVER_EVERY_US));
        assert!(d.done() && !d.wants_link());
    }
}
