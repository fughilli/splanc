//! What the group last changed to, as each lamp knows it, and which lamp missed a change
//! (docs/design/mesh-m6.md "A lamp that missed a change"). Announced with the capability
//! broadcast ([`crate::gateway::CapsMsg`]); compared when it arrives, nothing kept per lamp.

/// A lamp's announcement: the last change of the group's look it knows, and since when it
/// shows its own effect instead.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct LookMsg {
    /// The group effect's id (firmware `GroupLook::id_of`); 0 = none known.
    pub id: [u8; 8],
    /// When the group changed to it: mesh seconds + 1, 0 unknown.
    pub at_s: u32,
    /// It shows its own effect since then (mesh seconds + 1); 0 = it shows the group's, or
    /// the time isn't known.
    pub own_s: u32,
}

/// Changes this close can't be ordered: this gateway's wins. A share carries its gateway's
/// own time, so the lamps agree; a cue's switch and a relayed control are stamped by each lamp
/// on arrival, a rounded second or so apart. Nobody changes the group from one lamp, goes to
/// another and changes it again within it.
pub const SAME_S: u32 = 2;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Verdict {
    /// Nothing to do, or nothing known.
    Leave,
    /// The other lamp missed the group's last change: send it a catch-up.
    Missed,
    /// The other lamp knows a newer change than this one: never push ours; tell the app.
    Behind,
}

impl LookMsg {
    pub const LEN: usize = 8 + 4 + 4;
    /// In the id's last byte: a scene's. (Cued again after an edit it is a new change under
    /// the same id; the same effect again is not.)
    pub const SCENE: u8 = 0x80;

    fn same(&self, o: &LookMsg) -> bool {
        self.id == o.id && (self.id[7] & Self::SCENE == 0 || self.at_s.abs_diff(o.at_s) <= SAME_S)
    }

    /// `t`, a change time, after mesh time jumped by `jump_s` seconds (0 stays unknown).
    pub fn moved(t: u32, jump_s: i32) -> u32 {
        if t == 0 {
            return 0;
        }
        t.saturating_add_signed(jump_s).max(1)
    }

    /// Its times, after mesh time jumped by `jump_s` seconds.
    pub fn rebase(&mut self, jump_s: i32) {
        (self.at_s, self.own_s) = (Self::moved(self.at_s, jump_s), Self::moved(self.own_s, jump_s));
    }

    pub fn known(&self) -> bool {
        self.id != [0; 8]
    }

    pub fn encode(&self, o: &mut [u8]) {
        o[..8].copy_from_slice(&self.id);
        o[8..12].copy_from_slice(&self.at_s.to_be_bytes());
        o[12..16].copy_from_slice(&self.own_s.to_be_bytes());
    }

    pub fn decode(b: &[u8]) -> Option<LookMsg> {
        let u = |i: usize| b.get(i..i + 4)?.try_into().ok().map(u32::from_be_bytes);
        Some(LookMsg { id: b.get(..8)?.try_into().ok()?, at_s: u(8)?, own_s: u(12)? })
    }

    /// This gateway (`self`) against what another lamp announced.
    pub fn against(&self, o: &LookMsg) -> Verdict {
        // An older firmware, a new lamp, or a time from before mesh time restarted: no
        // conclusion (a lamp that joins a session is caught up as ever).
        if !self.known() || !o.known() || self.at_s == 0 || self.same(o) {
            return Verdict::Leave;
        }
        // Whatever it shows: it knows a newer change of the group.
        if o.at_s > self.at_s.saturating_add(SAME_S) {
            return Verdict::Behind;
        }
        // Its own effect, chosen at or after the group's change: the user's choice there.
        if o.own_s != 0 && o.own_s >= self.at_s {
            return Verdict::Leave;
        }
        // (An unknown time is older than any known one: from before mesh time began.)
        Verdict::Missed
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const fn l(id: u8, at_s: u32, own_s: u32) -> LookMsg {
        LookMsg { id: [id; 8], at_s, own_s }
    }

    #[test]
    fn who_missed_a_change() {
        use Verdict::*;
        let gw = l(2, 200, 0);
        for (o, want, why) in [
            (l(1, 100, 0), Missed, "shows the group's older look"),
            (l(1, 0, 0), Missed, "a time from before a power cut is older than any known one"),
            (l(2, 100, 0), Leave, "the same look"),
            (l(1, 100, 150), Missed, "its own effect, chosen before the group's change"),
            (l(1, 100, 200), Leave, "its own effect, chosen in the same second"),
            (l(1, 100, 260), Leave, "its own effect, chosen after"),
            (l(3, 300, 0), Behind, "it knows a newer change"),
            (l(3, 300, 310), Behind, "it knows a newer change, whatever it shows since"),
            (l(3, 202, 0), Missed, "stamped a rounded second apart: this gateway's wins"),
            (l(3, 203, 0), Behind, "a real difference"),
            (l(2, 260, 0), Leave, "the same effect picked again"),
            (LookMsg::default(), Leave, "older firmware or a new lamp: nothing known"),
        ] {
            assert_eq!(gw.against(&o), want, "{why}");
        }
        let s = l(0x82, 200, 0);
        assert_eq!(s.against(&l(0x82, 201, 0)), Leave, "the same scene");
        assert_eq!(s.against(&l(0x82, 100, 0)), Missed, "the same scene, cued again since");
        assert_eq!(LookMsg::default().against(&l(1, 100, 0)), Leave, "we know nothing");
        assert_eq!(l(2, 0, 0).against(&l(1, 100, 0)), Leave, "our time is unknown: never pushed");
    }

    /// Three lamps, any of them the gateway: an older look is never sent over a newer one.
    #[test]
    fn an_older_look_never_wins() {
        for a in 0..40u32 {
            for b in 0..40u32 {
                if l(1, a, 0).against(&l(2, b, 0)) == Verdict::Missed {
                    assert!(b <= a + SAME_S, "{a} sent over {b}");
                }
            }
        }
    }

    #[test]
    fn the_announcement_travels() {
        let m = LookMsg { id: *b"abcdefgh", at_s: 0x01020304, own_s: 7 };
        let mut b = [0u8; LookMsg::LEN];
        m.encode(&mut b);
        assert_eq!(LookMsg::decode(&b), Some(m));
        assert_eq!(LookMsg::decode(&b[..15]), None);
    }
}
