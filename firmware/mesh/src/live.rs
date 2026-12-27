//! Latest-wins coalescing of live moves on a gateway (ctrldrop C9; docs/design/live-control.md
//! "Whole mesh").
//!
//! A slider dragged with "Control the whole mesh" on sends the gateway a fire-and-forget
//! `mesh_send{set_uniforms{commit: false, seq}}` per batch, at up to the app's 60 Hz. The
//! outbox drains at radio pace (4 slots on a C6), so relaying each batch as its own control
//! refused most of a fast drag with `MESH_SEND_BUSY`, and the app stalled on each refusal.
//!
//! A live move is not queued as a packet. It waits here, one entry per (connection, targets,
//! deck, effect), until the outbox has room; a newer move for the same key merges into it
//! before it is sealed: the newer value of every uniform slot wins, and slots only the older
//! move carried are kept (two sliders dragged at once lose neither). Nothing is ever replaced
//! in the outbox itself: a packet there already has its envelope counter and MACs, and may be
//! on the air.
//!
//! What is a live move (all of): the `set_uniforms` arm, `commit` present and false, a
//! non-zero `seq`, no `apply_at_ms`. Everything else (a committed set, anything awaited, a
//! scheduled or held change) is relayed as before and never merged or dropped here. A
//! committed set that follows removes the slots it carries from waiting moves of its deck
//! (it is newer); an effect change drops the waiting moves (their slots mean nothing to the
//! new effect), as the app's own live channel does.
//!
//! Fixed-size, no allocation.

use crate::gateway::arm;
use crate::ports::Targets;

/// Waiting live moves: one per (connection, targets, deck, effect). Two covers a crossfade
/// show (both decks dragged); a third key pushes the oldest out (sent if the outbox has room,
/// else dropped and counted: its slots' values come back with the app's commit).
pub const LIVE_SLOTS: usize = 2;
/// The largest live move (the app's mesh inner cap, `MESH_INNER_MAX`).
pub const LIVE_MAX: usize = 160;

/// `SetUniforms` field numbers (ledmapper.proto).
mod f {
    pub const VALUES: u32 = 1;
    pub const COMMIT: u32 = 2;
    pub const DECK: u32 = 3;
    pub const SEQ: u32 = 4;
    pub const APPLY_AT: u32 = 5;
    pub const EFFECT_ID: u32 = 6;
}

/// What makes two live moves the same stream.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Key {
    pub deck: u32,
    /// FNV-1a of `effect_id` (0: none).
    pub effect: u32,
}

/// A waiting live move.
#[derive(Clone, Copy)]
pub struct Entry {
    pub conn: usize,
    pub op_id: u32,
    pub targets: Targets,
    pub key: Key,
    pub len: usize,
    pub buf: [u8; LIVE_MAX],
    /// Stage order (the oldest goes first).
    pub order: u32,
}

impl Entry {
    pub fn inner(&self) -> &[u8] {
        &self.buf[..self.len]
    }
}

/// What [`Table::stage`] did.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Staged {
    /// A new entry.
    New,
    /// Merged into the waiting move of the same key.
    Merged,
    /// The merge did not fit [`LIVE_MAX`]: the newer move replaced the waiting one whole.
    Replaced,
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

pub(crate) fn put_varint(mut v: u64, out: &mut [u8], o: &mut usize) -> Option<()> {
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

/// One top-level field: (number, wire type, value for varints, the field's whole byte range,
/// the payload range for length-delimited fields).
pub(crate) struct Field {
    pub(crate) num: u32,
    pub(crate) wt: u8,
    pub(crate) v: u64,
    pub(crate) all: core::ops::Range<usize>,
    pub(crate) payload: core::ops::Range<usize>,
}

/// The fields of a message body, in order; None if malformed.
pub(crate) fn fields(b: &[u8]) -> impl Iterator<Item = Option<Field>> + '_ {
    let mut o = 0usize;
    let mut bad = false;
    core::iter::from_fn(move || {
        if bad || o >= b.len() {
            return None;
        }
        let start = o;
        let r = (|| {
            let key = varint(b, &mut o)?;
            let num = u32::try_from(key >> 3).ok()?;
            let wt = (key & 7) as u8;
            let mut v = 0;
            let mut payload = o..o;
            match wt {
                0 => v = varint(b, &mut o)?,
                1 => o = o.checked_add(8)?,
                2 => {
                    let n = usize::try_from(varint(b, &mut o)?).ok()?;
                    payload = o..o.checked_add(n)?;
                    o = payload.end;
                }
                5 => o = o.checked_add(4)?,
                _ => return None,
            }
            (o <= b.len() && num != 0).then_some(Field { num, wt, v, all: start..o, payload })
        })();
        if r.is_none() {
            bad = true;
        }
        Some(r)
    })
}

/// The `set_uniforms` body of `inner` (a `ClientMessage`), if that is its arm.
fn set_uniforms_body(inner: &[u8]) -> Option<&[u8]> {
    let (a, body) = crate::gateway::client_arm(inner)?;
    (a == arm::SET_UNIFORMS).then(|| &inner[body])
}

/// A `UniformValue`'s slot (field 1; 0 when absent).
fn slot_of(uv: &[u8]) -> Option<u32> {
    let mut slot = 0;
    for fl in fields(uv) {
        let fl = fl?;
        if fl.num == 1 && fl.wt == 0 {
            slot = fl.v as u32;
        }
    }
    Some(slot)
}

fn fnv(b: &[u8]) -> u32 {
    let mut h: u32 = 0x811c_9dc5;
    for &x in b {
        h = (h ^ u32::from(x)).wrapping_mul(0x0100_0193);
    }
    h
}

/// The key of `inner` if it is a live move (module docs), else None.
pub fn classify(inner: &[u8]) -> Option<Key> {
    if inner.len() > LIVE_MAX {
        return None;
    }
    let body = set_uniforms_body(inner)?;
    let (mut commit, mut seq, mut key) = (None, 0, Key { deck: 0, effect: 0 });
    for fl in fields(body) {
        let fl = fl?;
        match (fl.num, fl.wt) {
            (f::VALUES, 2) => {
                slot_of(&body[fl.payload])?;
            }
            (f::COMMIT, 0) => commit = Some(fl.v != 0),
            (f::DECK, 0) => key.deck = fl.v as u32,
            (f::SEQ, 0) => seq = fl.v,
            (f::APPLY_AT, _) => return None,
            (f::EFFECT_ID, 2) => key.effect = fnv(&body[fl.payload]),
            (f::VALUES | f::COMMIT | f::DECK | f::SEQ | f::EFFECT_ID, _) => return None,
            _ => {}
        }
    }
    (commit == Some(false) && seq != 0).then_some(key)
}

/// Does `set_uniforms` body `newer` set everything `older` sets: the same deck and effect, and
/// a value for every slot `older` carries (stack.rs `same_setting`: a kept command it replaces).
pub fn covers(older: &[u8], newer: &[u8]) -> bool {
    let effect = |b: &[u8]| fields(b).flatten().find(|fl| fl.num == f::EFFECT_ID && fl.wt == 2).map(|fl| fnv(&b[fl.payload]));
    if deck_of(older).is_none() || deck_of(older) != deck_of(newer) || effect(older) != effect(newer) {
        return false;
    }
    fields(older).all(|fl| match fl {
        Some(fl) if fl.num == f::VALUES && fl.wt == 2 => slot_of(&older[fl.payload]).is_some_and(|s| has_slot(newer, s)),
        Some(_) => true,
        None => false,
    })
}

/// Does `values` (a body) carry a `UniformValue` for `slot`?
fn has_slot(body: &[u8], slot: u32) -> bool {
    fields(body).flatten().any(|fl| fl.num == f::VALUES && fl.wt == 2 && slot_of(&body[fl.payload]) == Some(slot))
}

/// Wrap `body` as `ClientMessage{set_uniforms}` into `out`.
fn wrap(body: &[u8], out: &mut [u8]) -> Option<usize> {
    let mut o = 0;
    put_varint((u64::from(arm::SET_UNIFORMS) << 3) | 2, out, &mut o)?;
    put_varint(body.len() as u64, out, &mut o)?;
    out.get_mut(o..o + body.len())?.copy_from_slice(body);
    Some(o + body.len())
}

/// `newer` with every `UniformValue` of `older` whose slot `newer` does not carry, into
/// `out` (both live moves of one key). None if it does not fit.
pub fn merge(older: &[u8], newer: &[u8], out: &mut [u8]) -> Option<usize> {
    let ob = set_uniforms_body(older)?;
    let nb = set_uniforms_body(newer)?;
    let mut body = [0u8; LIVE_MAX];
    let mut n = 0;
    let mut push = |b: &[u8]| -> Option<()> {
        body.get_mut(n..n + b.len())?.copy_from_slice(b);
        n += b.len();
        Some(())
    };
    push(nb)?;
    for fl in fields(ob) {
        let fl = fl?;
        if fl.num == f::VALUES && fl.wt == 2 && !has_slot(nb, slot_of(&ob[fl.payload.clone()])?) {
            push(&ob[fl.all])?;
        }
    }
    let len = wrap(&body[..n], out)?;
    (len <= LIVE_MAX).then_some(len)
}

/// `inner` (a live move) without the `UniformValue`s whose slot `covers` (a `set_uniforms`
/// body) carries, into `out`. Some(0) when no value is left.
fn strip(inner: &[u8], covers: &[u8], out: &mut [u8]) -> Option<usize> {
    let b = set_uniforms_body(inner)?;
    let mut body = [0u8; LIVE_MAX];
    let (mut n, mut values) = (0, 0);
    for fl in fields(b) {
        let fl = fl?;
        if fl.num == f::VALUES && fl.wt == 2 {
            if has_slot(covers, slot_of(&b[fl.payload.clone()])?) {
                continue;
            }
            values += 1;
        }
        let part = &b[fl.all];
        body.get_mut(n..n + part.len())?.copy_from_slice(part);
        n += part.len();
    }
    if values == 0 {
        return Some(0);
    }
    wrap(&body[..n], out)
}

/// The deck a `set_uniforms` body names (field 3; 0 when absent).
fn deck_of(body: &[u8]) -> Option<u32> {
    let mut deck = 0;
    for fl in fields(body) {
        let fl = fl?;
        if fl.num == f::DECK && fl.wt == 0 {
            deck = fl.v as u32;
        }
    }
    Some(deck)
}

/// The gateway's waiting live moves.
#[derive(Clone, Copy)]
pub struct Table {
    slots: [Option<Entry>; LIVE_SLOTS],
    next_order: u32,
    /// Moves merged into a waiting one (or replacing it whole) instead of being queued.
    pub coalesced: u32,
    /// Waiting moves dropped: pushed out by a third key with no outbox room, or superseded
    /// whole by a committed set / an effect change.
    pub dropped: u32,
}

impl Default for Table {
    fn default() -> Self {
        Self::new()
    }
}

impl Table {
    pub const fn new() -> Table {
        Table { slots: [None; LIVE_SLOTS], next_order: 0, coalesced: 0, dropped: 0 }
    }

    pub fn is_empty(&self) -> bool {
        self.slots.iter().all(|s| s.is_none())
    }

    pub fn len(&self) -> usize {
        self.slots.iter().flatten().count()
    }

    pub fn clear(&mut self) {
        self.slots = [None; LIVE_SLOTS];
    }

    /// The oldest waiting move.
    pub fn oldest(&self) -> Option<&Entry> {
        self.slots.iter().flatten().min_by_key(|e| e.order)
    }

    /// Take the oldest waiting move (it is being sent).
    pub fn take_oldest(&mut self) -> Option<Entry> {
        let i = (0..LIVE_SLOTS).filter(|&i| self.slots[i].is_some()).min_by_key(|&i| self.slots[i].map_or(0, |e| e.order))?;
        self.slots[i].take()
    }

    /// Stage live move `inner` (key `key`, from [`classify`]). None when every slot holds
    /// another key: the caller sends or drops [`Table::take_oldest`] and stages again.
    pub fn stage(&mut self, conn: usize, op_id: u32, targets: Targets, key: Key, inner: &[u8]) -> Option<Staged> {
        let order = self.next_order;
        if let Some(e) = self.slots.iter_mut().flatten().find(|e| e.conn == conn && e.targets == targets && e.key == key) {
            let mut buf = [0u8; LIVE_MAX];
            let staged = match merge(e.inner(), inner, &mut buf) {
                Some(n) => {
                    e.buf = buf;
                    e.len = n;
                    Staged::Merged
                }
                None => {
                    e.buf[..inner.len()].copy_from_slice(inner);
                    e.len = inner.len();
                    Staged::Replaced
                }
            };
            // The newest op id: it is the newest app intent (members see one control).
            e.op_id = op_id;
            self.coalesced += 1;
            return Some(staged);
        }
        let slot = self.slots.iter_mut().find(|s| s.is_none())?;
        let mut buf = [0u8; LIVE_MAX];
        buf[..inner.len()].copy_from_slice(inner);
        *slot = Some(Entry { conn, op_id, targets, key, len: inner.len(), buf, order });
        self.next_order = order.wrapping_add(1);
        Some(Staged::New)
    }

    /// A control that is not a live move (`inner`) is about to be relayed: what it
    /// supersedes goes. A `set_uniforms` (committed, awaited, scheduled) is newer than every
    /// waiting move of its deck for the slots it carries; an effect change (or a loop /
    /// stored effect taking the deck) makes every waiting move meaningless.
    pub fn supersede(&mut self, inner: &[u8]) {
        let Some((a, body)) = crate::gateway::client_arm(inner) else { return };
        match a {
            arm::SET_UNIFORMS => {
                let covers = &inner[body];
                let Some(deck) = deck_of(covers) else { return };
                let mut gone = 0;
                for s in self.slots.iter_mut() {
                    let Some(e) = s.as_mut().filter(|e| e.key.deck == deck) else { continue };
                    let mut buf = [0u8; LIVE_MAX];
                    match strip(e.inner(), covers, &mut buf) {
                        Some(0) => {
                            *s = None;
                            gone += 1;
                        }
                        Some(n) => {
                            e.buf = buf;
                            e.len = n;
                        }
                        None => {}
                    }
                }
                self.dropped += gone;
            }
            arm::SET_EFFECT | arm::SUBMIT_EFFECT | arm::LOAD_STORED_EFFECT | arm::SET_LOOP | arm::LOOP_CONTROL => self.drop_all(),
            _ => {}
        }
    }

    /// Drop the waiting moves of connection `conn` (it closed: its session signs nothing).
    pub fn drop_conn(&mut self, conn: usize) {
        for s in self.slots.iter_mut() {
            if s.is_some_and(|e| e.conn == conn) {
                *s = None;
                self.dropped += 1;
            }
        }
    }

    /// Drop every waiting move (an effect change: an effect share, too).
    pub fn drop_all(&mut self) {
        self.dropped += self.len() as u32;
        self.clear();
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// `UniformValue{slot, value: [v..]}` (packed floats).
    fn uv(slot: u32, v: &[f32]) -> Vec<u8> {
        let mut b = vec![];
        let mut o = [0u8; 10];
        if slot != 0 {
            b.push(0x08);
            let mut k = 0;
            put_varint(slot.into(), &mut o, &mut k).unwrap();
            b.extend_from_slice(&o[..k]);
        }
        b.push(0x12);
        b.push((v.len() * 4) as u8);
        for x in v {
            b.extend_from_slice(&x.to_le_bytes());
        }
        b
    }

    /// `ClientMessage{set_uniforms{values, commit?, deck, seq, apply_at?, effect_id?}}` as
    /// protobuf-es writes it.
    pub fn set_uniforms(values: &[(u32, f32)], commit: Option<bool>, deck: u32, seq: u32, apply_at: Option<u32>, effect: &str) -> Vec<u8> {
        let mut body = vec![];
        for &(s, v) in values {
            let u = uv(s, &[v]);
            body.push(0x0a);
            body.push(u.len() as u8);
            body.extend_from_slice(&u);
        }
        let mut put = |fnum: u32, v: u64| {
            let mut o = [0u8; 12];
            let mut k = 0;
            put_varint(u64::from(fnum) << 3, &mut o, &mut k).unwrap();
            put_varint(v, &mut o, &mut k).unwrap();
            body.extend_from_slice(&o[..k]);
        };
        if let Some(c) = commit {
            put(f::COMMIT, c as u64);
        }
        if deck != 0 {
            put(f::DECK, deck.into());
        }
        if seq != 0 {
            put(f::SEQ, seq.into());
        }
        if let Some(a) = apply_at {
            put(f::APPLY_AT, a.into());
        }
        if !effect.is_empty() {
            body.push(0x32);
            body.push(effect.len() as u8);
            body.extend_from_slice(effect.as_bytes());
        }
        let mut out = vec![0u8; body.len() + 4];
        let n = wrap(&body, &mut out).unwrap();
        out.truncate(n);
        out
    }

    /// The (slot, value) pairs of a `set_uniforms` inner, sorted by slot.
    pub fn values(inner: &[u8]) -> Vec<(u32, f32)> {
        let b = set_uniforms_body(inner).expect("set_uniforms");
        let mut v: Vec<(u32, f32)> = fields(b)
            .map(|f| f.expect("well formed"))
            .filter(|f| f.num == f::VALUES)
            .map(|fl| {
                let u = &b[fl.payload];
                let s = slot_of(u).unwrap();
                let p = fields(u).flatten().find(|g| g.num == 2).unwrap().payload;
                (s, f32::from_le_bytes(u[p.start..p.start + 4].try_into().unwrap()))
            })
            .collect();
        v.sort_by_key(|x| x.0);
        v
    }

    #[test]
    fn only_uncommitted_seqd_unscheduled_sets_are_live() {
        let k = Key { deck: 0, effect: 0 };
        assert_eq!(classify(&set_uniforms(&[(1, 0.5)], Some(false), 0, 7, None, "")), Some(k));
        assert_eq!(classify(&set_uniforms(&[(1, 0.5)], Some(false), 1, 7, None, "")).map(|k| k.deck), Some(1));
        // The commit, the legacy (unset commit), no seq, scheduled: relayed as is.
        assert_eq!(classify(&set_uniforms(&[(1, 0.5)], Some(true), 0, 7, None, "")), None);
        assert_eq!(classify(&set_uniforms(&[(1, 0.5)], None, 0, 7, None, "")), None);
        assert_eq!(classify(&set_uniforms(&[(1, 0.5)], Some(false), 0, 0, None, "")), None);
        assert_eq!(classify(&set_uniforms(&[(1, 0.5)], Some(false), 0, 7, Some(100), "")), None);
        // Another arm (set_brightness 31), malformed.
        assert_eq!(classify(&[0xfa, 0x01, 5, 0x0d, 0, 0, 0, 0x3f]), None);
        let mut m = set_uniforms(&[(1, 0.5)], Some(false), 0, 7, None, "");
        m.pop();
        assert_eq!(classify(&m), None);
        // effect_id is part of the key.
        let a = classify(&set_uniforms(&[(1, 0.5)], Some(false), 0, 7, None, "fx-a")).unwrap();
        let b = classify(&set_uniforms(&[(1, 0.5)], Some(false), 0, 7, None, "fx-b")).unwrap();
        assert_ne!(a, b);
    }

    #[test]
    fn merge_keeps_the_newer_value_and_the_older_only_slots() {
        let older = set_uniforms(&[(1, 0.1), (2, 0.2)], Some(false), 0, 7, None, "");
        let newer = set_uniforms(&[(2, 0.9), (3, 0.3)], Some(false), 0, 8, None, "");
        let mut out = [0u8; LIVE_MAX];
        let n = merge(&older, &newer, &mut out).unwrap();
        assert_eq!(values(&out[..n]), vec![(1, 0.1), (2, 0.9), (3, 0.3)]);
        // The merged move is still a live move of the same key, with the newer seq.
        assert_eq!(classify(&out[..n]), classify(&newer));
        let b = set_uniforms_body(&out[..n]).unwrap();
        assert_eq!(fields(b).flatten().find(|f| f.num == f::SEQ).map(|f| f.v), Some(8));
        // Slot 0 (absent field) is a slot like any other.
        let o0 = set_uniforms(&[(0, 0.4)], Some(false), 0, 7, None, "");
        let n0 = set_uniforms(&[(0, 0.6)], Some(false), 0, 8, None, "");
        let n = merge(&o0, &n0, &mut out).unwrap();
        assert_eq!(values(&out[..n]), vec![(0, 0.6)]);
    }

    #[test]
    fn a_table_merges_per_key_and_a_commit_supersedes_its_slots() {
        let mut t = Table::new();
        let live = |v: &[(u32, f32)], deck, seq| set_uniforms(v, Some(false), deck, seq, None, "");
        let m1 = live(&[(1, 0.1)], 0, 1);
        let k0 = classify(&m1).unwrap();
        assert_eq!(t.stage(0, 1, Targets::All, k0, &m1), Some(Staged::New));
        // Two sliders on deck A, alternating batches: one entry, both slots kept.
        let m2 = live(&[(2, 0.2)], 0, 2);
        assert_eq!(t.stage(0, 2, Targets::All, k0, &m2), Some(Staged::Merged));
        let m3 = live(&[(1, 0.3)], 0, 3);
        assert_eq!(t.stage(0, 3, Targets::All, k0, &m3), Some(Staged::Merged));
        assert_eq!(t.len(), 1);
        assert_eq!(values(t.oldest().unwrap().inner()), vec![(1, 0.3), (2, 0.2)]);
        assert_eq!(t.oldest().unwrap().op_id, 3);
        // Deck B is another stream; a third key finds no slot.
        let b1 = live(&[(1, 0.5)], 1, 4);
        assert_eq!(t.stage(0, 4, Targets::All, classify(&b1).unwrap(), &b1), Some(Staged::New));
        let g = live(&[(1, 0.5)], 0, 5);
        assert_eq!(t.stage(0, 5, Targets::Group(3), k0, &g), None);
        // A committed set of slot 1 on deck A: newer for slot 1, slot 2 still waits.
        t.supersede(&set_uniforms(&[(1, 0.35)], Some(true), 0, 0, None, ""));
        assert_eq!(values(t.oldest().unwrap().inner()), vec![(2, 0.2)]);
        // Covering every slot drops the entry; deck B is untouched.
        t.supersede(&set_uniforms(&[(2, 0.25)], Some(true), 0, 0, None, ""));
        assert_eq!(t.len(), 1);
        assert_eq!(t.oldest().unwrap().key.deck, 1);
        // An effect change drops what waits.
        t.supersede(&[0xb2, 0x01, 0x02, 0x0a, 0x00]); // set_effect(22){effect_id ""}
        assert!(t.is_empty());
        assert_eq!(t.dropped, 2);
        assert_eq!(t.coalesced, 2);
    }
}
