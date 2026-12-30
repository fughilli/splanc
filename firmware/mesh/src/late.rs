//! Late relayed controls (ctrldrop C12): what a member applies of a control that arrives
//! after a newer one from the same gateway.
//!
//! Relayed controls are broadcasts without ack or retry, and members rebroadcast them. A
//! member on a weak link that misses control X direct, then hears the newer Y direct, gets X
//! last from another member's rebroadcast. Its session used to refuse X as stale (sequence
//! <= last), which is harmless for a live move (a newer value is already applied) but loses a
//! COMMIT when X is one and Y is a live move, a commit of another slider, or another control.
//!
//! The session ([`crate::admin::Sessions`]) now accepts, on the CONTROL port only, a sequence
//! not seen yet within [`crate::admin::LATE_WINDOW`] frames below the last (a bitmap: a replay
//! is still refused). This table decides what of such a late control is applied, so it never
//! overwrites newer state: it remembers what the recent controls WROTE (per key, the newest
//! sequence) and applies a late control only where nothing newer wrote.
//!
//! - A late live move (an uncommitted `set_uniforms` / `blend_keypoints`, a seq'd
//!   `set_crossfade`) is refused, as before: latest wins, and the drag's commit follows.
//! - A late `set_uniforms` (a commit, unseq'd or scheduled) is applied without the slots a
//!   newer one of its deck committed (rewritten into [`LateTable::buf`]); refused whole after
//!   a newer effect change or keypoint blend on its deck. Live moves write nothing here, so a
//!   commit overtaken by a new drag of its own slider is applied: the commit is persisted and
//!   the drag's next move (and its closing commit) put the live value back on top.
//! - A late effect change is refused after a newer one on its deck; any other arm after a
//!   newer control of the same kind (a schedule or loop edit after a newer one of either
//!   kind: they share a key).
//! - What the table cannot tell (another session's control, older than its horizon after an
//!   eviction) is refused, as before.
//!
//! Fixed size, no allocation: it lives in the mesh block allocated at MESH ON.

use crate::gateway::{arm, client_arm};
use crate::live::{fields, put_varint};

/// Writes remembered. A gateway's late window is 32 frames; most of them are live moves
/// (no writes) or not for this member, so 12 keys cover it. An evicted key raises the horizon:
/// a late control at or below it is refused (the old behaviour), never misapplied.
pub const WRITES: usize = 12;
/// The largest late `set_uniforms` rewritten without its superseded slots (an app commit is
/// one slider, ~15 bytes); a larger one that needs it is refused.
pub const LATE_BUF: usize = 160;

const K_UNI: u8 = 1;
const K_DECK_UNI: u8 = 2;
const K_EFFECT: u8 = 3;
const K_ARM: u8 = 4;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Key {
    kind: u8,
    deck: u8,
    /// The slot (K_UNI) or the arm (K_ARM).
    n: u16,
}

#[derive(Clone, Copy, Debug)]
struct Write {
    /// The gateway sequence of the newest control that wrote `key` (0: a free entry).
    seq: u64,
    key: Key,
}

const FREE: Write = Write { seq: 0, key: Key { kind: 0, deck: 0, n: 0 } };

/// What to do with a late control.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Late {
    /// Deliver it as it came.
    Apply,
    /// Deliver `buf[..n]` instead: it without the slots newer commits wrote.
    Stripped(usize),
    /// Superseded, or the table can't tell: drop it.
    Refuse,
}

/// `set_uniforms` field numbers (ledmapper.proto).
mod su {
    pub const VALUES: u32 = 1;
    pub const COMMIT: u32 = 2;
    pub const DECK: u32 = 3;
    pub const SEQ: u32 = 4;
    pub const APPLY_AT: u32 = 5;
}

/// The arm, deck and liveness of a relayed control (None: malformed).
fn shape(inner: &[u8]) -> Option<(u32, core::ops::Range<usize>, u8, bool)> {
    let (a, body) = client_arm(inner)?;
    let b = &inner[body.clone()];
    let deck_field = match a {
        arm::SET_UNIFORMS => su::DECK,
        arm::SET_EFFECT | arm::LOAD_STORED_EFFECT => 2,
        arm::SUBMIT_EFFECT => 4,
        arm::BLEND_KEYPOINTS | arm::SET_FX_STATE => 1,
        _ => 0,
    };
    let (mut deck, mut commit, mut seq, mut at) = (0u64, None, 0u64, false);
    for fl in fields(b) {
        let fl = fl?;
        match (a, fl.num, fl.wt) {
            (_, n, 0) if n == deck_field => deck = fl.v,
            (arm::SET_UNIFORMS, su::COMMIT, 0) | (arm::BLEND_KEYPOINTS, 5, 0) => commit = Some(fl.v != 0),
            (arm::SET_UNIFORMS, su::SEQ, 0) | (arm::SET_CROSSFADE, 3, 0) => seq = fl.v,
            (arm::SET_UNIFORMS, su::APPLY_AT, _) => at = true,
            _ => {}
        }
    }
    let live = match a {
        arm::SET_UNIFORMS => seq != 0 && commit == Some(false) && !at,
        arm::BLEND_KEYPOINTS => commit == Some(false),
        arm::SET_CROSSFADE => seq != 0,
        _ => false,
    };
    Some((a, body, deck.min(u8::MAX as u64) as u8, live))
}

/// A `UniformValue`'s slot (field 1; 0 when absent).
fn slot_of(uv: &[u8]) -> Option<u16> {
    let mut slot = 0;
    for fl in fields(uv) {
        let fl = fl?;
        if fl.num == 1 && fl.wt == 0 {
            slot = fl.v.min(u16::MAX as u64) as u16;
        }
    }
    Some(slot)
}

/// The keys a (non-live) control writes, through `f`.
fn each_key(a: u32, body: &[u8], deck: u8, mut f: impl FnMut(Key)) -> Option<()> {
    let k = |kind, deck, n| Key { kind, deck, n };
    match a {
        arm::SET_UNIFORMS => {
            for fl in fields(body) {
                let fl = fl?;
                if fl.num == su::VALUES && fl.wt == 2 {
                    f(k(K_UNI, deck, slot_of(&body[fl.payload])?));
                }
            }
        }
        arm::BLEND_KEYPOINTS | arm::SET_FX_STATE => f(k(K_DECK_UNI, deck, 0)),
        arm::SET_EFFECT | arm::SUBMIT_EFFECT | arm::LOAD_STORED_EFFECT => f(k(K_EFFECT, deck, 0)),
        arm::LOOP_CONTROL => {
            f(k(K_EFFECT, 0, 0));
            f(k(K_EFFECT, 1, 0));
            f(k(K_ARM, 0, arm::LOOP_CONTROL as u16));
        }
        arm::SET_LOOP | arm::DELETE_LOOP => f(k(K_ARM, 0, arm::SET_LOOP as u16)),
        arm::SET_SCHEDULE | arm::DELETE_SCHEDULE => f(k(K_ARM, 0, arm::SET_SCHEDULE as u16)),
        _ => f(k(K_ARM, 0, a.min(u16::MAX as u32) as u16)),
    }
    Some(())
}

/// `new` writes all that `old` does, so `old` need not be said again. (A live move is no
/// stand-in for a commit.)
pub fn replaces(old: &[u8], new: &[u8]) -> bool {
    let (Some((a, ob, od, old_live)), Some((b, nb, nd, new_live))) = (shape(old), shape(new)) else { return false };
    if a != b || od != nd || new_live && !old_live {
        return false;
    }
    let mut all = true;
    let known = each_key(a, &old[ob], od, |k| {
        let mut there = false;
        let _ = each_key(b, &new[nb.clone()], nd, |j| there |= j == k);
        all &= there;
    });
    known.is_some() && all
}

/// A member's recent control writes, for judging late controls (module docs).
pub struct LateTable {
    /// The admin session the writes belong to (sequences of two gateways don't compare).
    session: u32,
    /// Writes at or below this sequence may be forgotten: a late control there is refused.
    horizon: u64,
    w: [Write; WRITES],
    /// A late `set_uniforms` without its superseded slots ([`Late::Stripped`]).
    pub buf: [u8; LATE_BUF],
    /// Late controls delivered whole, without some slots, and refused.
    pub applied: u32,
    pub stripped: u32,
    pub refused: u32,
}

impl Default for LateTable {
    fn default() -> Self {
        Self::new()
    }
}

impl LateTable {
    pub const fn new() -> LateTable {
        LateTable { session: 0, horizon: u64::MAX, w: [FREE; WRITES], buf: [0; LATE_BUF], applied: 0, stripped: 0, refused: 0 }
    }

    /// Forget every write (the mesh was left, or the session state reset).
    pub fn clear(&mut self) {
        self.session = 0;
        self.horizon = u64::MAX;
        self.w = [FREE; WRITES];
    }

    /// Writes from another session than the table's: start over, knowing nothing below `seq`.
    fn switch(&mut self, session: u32, seq: u64) {
        if session != self.session {
            self.w = [FREE; WRITES];
            self.session = session;
            self.horizon = seq.saturating_sub(1);
        }
    }

    /// Record that a control at `seq` wrote `key` (the newest sequence per key stays).
    fn record(&mut self, key: Key, seq: u64) {
        if let Some(e) = self.w.iter_mut().find(|e| e.seq != 0 && e.key == key) {
            e.seq = e.seq.max(seq);
            return;
        }
        let i = (0..WRITES).min_by_key(|&i| self.w[i].seq).unwrap_or(0);
        if self.w[i].seq != 0 {
            self.horizon = self.horizon.max(self.w[i].seq);
        }
        self.w[i] = Write { seq, key };
    }

    fn newer(&self, seq: u64, f: impl Fn(Key) -> bool) -> bool {
        self.w.iter().any(|e| e.seq > seq && f(e.key))
    }

    fn record_all(&mut self, a: u32, body: &[u8], deck: u8, seq: u64) {
        let mut keys = [FREE.key; 3];
        let mut n = 0usize;
        // set_uniforms: record per value (any count); the other arms have at most 3 keys.
        if a == arm::SET_UNIFORMS {
            let _ = each_key(a, body, deck, |k| self.record(k, seq));
            return;
        }
        let _ = each_key(a, body, deck, |k| {
            if n < keys.len() {
                keys[n] = k;
                n += 1;
            }
        });
        for k in &keys[..n] {
            self.record(*k, seq);
        }
    }

    /// An in-order control of `session` at `seq` was accepted: remember what it writes.
    pub fn note(&mut self, session: u32, seq: u64, inner: &[u8]) {
        self.switch(session, seq);
        let Some((a, body, deck, live)) = shape(inner) else { return };
        if !live {
            self.record_all(a, &inner[body], deck, seq);
        }
    }

    /// An admin scene (an effect share) at `seq` took both decks.
    pub fn note_scene(&mut self, session: u32, seq: u64) {
        self.switch(session, seq);
        self.record(Key { kind: K_EFFECT, deck: 0, n: 0 }, seq);
        self.record(Key { kind: K_EFFECT, deck: 1, n: 0 }, seq);
    }

    /// A late control of `session` at `seq` (accepted by the session, unseen, older than its
    /// last): what of it to apply (module docs). Counted.
    pub fn late(&mut self, session: u32, seq: u64, inner: &[u8]) -> Late {
        let r = self.judge(session, seq, inner);
        match r {
            Late::Apply => self.applied += 1,
            Late::Stripped(_) => self.stripped += 1,
            Late::Refuse => self.refused += 1,
        }
        r
    }

    fn judge(&mut self, session: u32, seq: u64, inner: &[u8]) -> Late {
        if session != self.session || seq <= self.horizon {
            return Late::Refuse;
        }
        let Some((a, body, deck, live)) = shape(inner) else { return Late::Refuse };
        if live {
            return Late::Refuse;
        }
        let effect = |d: u8| move |k: Key| k.kind == K_EFFECT && k.deck == d;
        let refuse = match a {
            arm::SET_UNIFORMS => self.newer(seq, |k| (k.kind == K_EFFECT || k.kind == K_DECK_UNI) && k.deck == deck),
            arm::BLEND_KEYPOINTS | arm::SET_FX_STATE => self.newer(seq, |k| matches!(k.kind, K_EFFECT | K_DECK_UNI | K_UNI) && k.deck == deck),
            arm::SET_EFFECT | arm::SUBMIT_EFFECT | arm::LOAD_STORED_EFFECT => self.newer(seq, effect(deck)),
            _ => {
                let mut any = false;
                let _ = each_key(a, &inner[body.clone()], deck, |k| any |= self.newer(seq, |e| e == k));
                any
            }
        };
        if refuse {
            return Late::Refuse;
        }
        let r = if a == arm::SET_UNIFORMS { self.strip(seq, inner, body.clone(), deck) } else { Late::Apply };
        if r != Late::Refuse {
            self.record_all(a, &inner[body], deck, seq);
        }
        r
    }

    /// A late `set_uniforms` without the slots a newer control of its deck wrote.
    fn strip(&mut self, seq: u64, inner: &[u8], body: core::ops::Range<usize>, deck: u8) -> Late {
        let b = &inner[body];
        let gone = |fl: &crate::live::Field| -> bool {
            fl.num == su::VALUES && fl.wt == 2 && slot_of(&b[fl.payload.clone()]).is_some_and(|s| self.newer(seq, |k| k.kind == K_UNI && k.deck == deck && k.n == s))
        };
        let (mut kept, mut any_gone) = (0usize, false);
        for fl in fields(b) {
            let Some(fl) = fl else { return Late::Refuse };
            if gone(&fl) {
                any_gone = true;
            } else {
                kept += fl.all.len();
            }
        }
        if !any_gone {
            return Late::Apply;
        }
        // ClientMessage{set_uniforms (23) = kept fields}: written straight into buf.
        let mut out = [0u8; LATE_BUF];
        let mut o = 0;
        if put_varint((u64::from(arm::SET_UNIFORMS) << 3) | 2, &mut out, &mut o).is_none() || put_varint(kept as u64, &mut out, &mut o).is_none() {
            return Late::Refuse;
        }
        for fl in fields(b).flatten() {
            if gone(&fl) {
                continue;
            }
            let part = &b[fl.all];
            let Some(dst) = out.get_mut(o..o + part.len()) else { return Late::Refuse };
            dst.copy_from_slice(part);
            o += part.len();
        }
        self.buf = out;
        Late::Stripped(o)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::live::tests::set_uniforms as su_msg;

    const S: u32 = 7;

    fn commit(slot: u32, v: f32) -> Vec<u8> {
        su_msg(&[(slot, v)], Some(true), 0, 0, None, "")
    }

    fn live(slot: u32, v: f32, seq: u32) -> Vec<u8> {
        su_msg(&[(slot, v)], Some(false), 0, seq, None, "")
    }

    /// A table that has seen the session's controls from sequence 1 on.
    fn warm() -> LateTable {
        let mut t = LateTable::new();
        t.note(S, 1, &live(9, 0.0, 1));
        t
    }

    fn arm_msg(a: u32, body: &[u8]) -> Vec<u8> {
        let mut m = vec![];
        let mut o = 0;
        let mut b = [0u8; 8];
        put_varint((u64::from(a) << 3) | 2, &mut b, &mut o).unwrap();
        m.extend_from_slice(&b[..o]);
        m.push(body.len() as u8);
        m.extend_from_slice(body);
        m
    }

    #[test]
    fn only_a_newer_value_of_the_same_control_replaces_it() {
        let both = su_msg(&[(3, 0.1), (4, 0.2)], Some(true), 0, 0, None, "");
        let bright = arm_msg(arm::SET_BRIGHTNESS, &[0x0d, 0, 0, 0, 0]);
        assert!(replaces(&commit(3, 0.1), &commit(3, 0.2)) && replaces(&commit(3, 0.1), &both));
        assert!(!replaces(&both, &commit(3, 0.2)), "slot 4 would be lost");
        assert!(!replaces(&commit(3, 0.1), &commit(4, 0.2)) && !replaces(&bright, &commit(3, 0.2)));
        assert!(replaces(&bright, &bright));
        // A live move is not kept over a restart, so it does not stand in for a commit.
        assert!(replaces(&live(3, 0.1, 1), &live(3, 0.2, 2)) && replaces(&live(3, 0.1, 1), &commit(3, 0.2)));
        assert!(!replaces(&commit(3, 0.1), &live(3, 0.2, 2)));
        let deck1 = su_msg(&[(3, 0.2)], Some(true), 1, 0, None, "");
        assert!(!replaces(&commit(3, 0.1), &deck1), "another deck");
    }

    #[test]
    fn a_late_commit_is_applied_unless_a_newer_commit_wrote_its_slot() {
        let mut t = warm();
        t.note(S, 10, &live(1, 0.5, 3));
        // Commit of slot 3 at 9 after a live move at 10: applied whole.
        assert_eq!(t.late(S, 9, &commit(3, 0.25)), Late::Apply);
        // A newer commit of slot 4 at 12; a late commit of slot 4 at 11 is superseded...
        t.note(S, 12, &commit(4, 0.75));
        let x = su_msg(&[(4, 0.1), (5, 0.2)], Some(true), 0, 0, None, "");
        let Late::Stripped(n) = t.late(S, 11, &x) else { panic!() };
        assert_eq!(crate::live::tests::values(&t.buf[..n]), vec![(5, 0.2)], "only slot 5 is left");
        // ...a late commit of slot 4 alone keeps its commit flag and no values.
        let Late::Stripped(n) = t.late(S, 11, &commit(4, 0.1)) else { panic!() };
        assert!(crate::live::tests::values(&t.buf[..n]).is_empty());
        // A late live move: refused.
        assert_eq!(t.late(S, 11, &live(6, 0.5, 2)), Late::Refuse);
        assert_eq!((t.applied, t.stripped, t.refused), (1, 2, 1));
    }

    #[test]
    fn an_effect_change_supersedes_older_uniforms_and_effect_changes_of_its_deck() {
        let mut t = warm();
        t.note(S, 20, &arm_msg(arm::SET_EFFECT, &[0x0a, 1, b'e']));
        assert_eq!(t.late(S, 19, &commit(3, 0.25)), Late::Refuse);
        assert_eq!(t.late(S, 18, &arm_msg(arm::SET_EFFECT, &[0x0a, 1, b'd'])), Late::Refuse);
        // Deck B's effect change, older, is a different key.
        assert_eq!(t.late(S, 18, &arm_msg(arm::SET_EFFECT, &[0x0a, 1, b'd', 0x10, 1])), Late::Apply);
        // Brightness: superseded only by a newer brightness.
        assert_eq!(t.late(S, 17, &arm_msg(arm::SET_BRIGHTNESS, &[0x0d, 0, 0, 0, 0x3f])), Late::Apply);
        t.note(S, 21, &arm_msg(arm::SET_BRIGHTNESS, &[0x0d, 0, 0, 0x80, 0x3e]));
        assert_eq!(t.late(S, 19, &arm_msg(arm::SET_BRIGHTNESS, &[0x0d, 0, 0, 0, 0x3f])), Late::Refuse);
    }

    /// The table lives in the mesh block (heap at MESH ON): keep it small.
    #[test]
    fn the_table_fits_its_budget() {
        assert!(core::mem::size_of::<LateTable>() <= 384, "{}", core::mem::size_of::<LateTable>());
    }

    #[test]
    fn what_the_table_cannot_tell_is_refused() {
        let mut t = LateTable::new();
        // Nothing noted yet; then another session's, and below the first noted sequence.
        assert_eq!(t.late(S, 5, &commit(1, 0.5)), Late::Refuse);
        t.note(S, 100, &live(1, 0.5, 1));
        assert_eq!(t.late(S + 1, 99, &commit(1, 0.5)), Late::Refuse);
        assert_eq!(t.late(S, 99, &commit(1, 0.5)), Late::Refuse);
        assert_eq!(t.late(S, 101, &commit(1, 0.5)), Late::Apply);
        // An evicted write raises the horizon.
        for i in 0..WRITES as u32 + 1 {
            t.note(S, 200 + u64::from(i), &commit(10 + i, 0.5));
        }
        assert_eq!(t.late(S, 200, &commit(40, 0.5)), Late::Refuse);
        assert_eq!(t.late(S, 201, &commit(40, 0.5)), Late::Apply);
    }
}
