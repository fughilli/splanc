//! A clock record from the mesh, through a lamp's own clock, into its schedules: an old record that
//! comes late, and two gateways whose clocks differ, move the clock at most once and run each rule
//! once.

use ledmapper_clock::{Applied, Offer, PosixTz, Source, WallClock};
use ledmapper_schedule::{Action, Engine, Rule, Str, When};
use splanc_mesh::wallclock::{WallMesh, WallRecord, Zone};

const S: i64 = 1_000_000;
/// 2026-11-25T06:59:00Z.
const T0: i64 = (1_795_564_800 + 7 * 3600 - 60) * S;
const ME: u16 = 0x3003;

struct Lamp {
    wall: WallMesh,
    clock: WallClock,
    rules: Engine,
    offered: Option<(u32, u16, i64)>,
    steps: Vec<i64>,
    /// Each rule that ran, and the instant it was due (UTC s).
    fired: Vec<(u8, i64)>,
}

impl Lamp {
    /// Rules at 06:00, 07:00 and 07:05.
    fn new() -> Lamp {
        let mut rules = Engine::new();
        for (id, minute) in [(1, 6 * 60), (2, 7 * 60), (3, 7 * 60 + 5)] {
            let action = Action::Power { on: true, duration_ms: 0 };
            rules.upsert(&Rule { id, enabled: true, label: Str::EMPTY, when: When::local(minute, 0), action, block: 0 }).unwrap();
        }
        Lamp { wall: WallMesh::new(), clock: WallClock::default(), rules, offered: None, steps: vec![], fired: vec![] }
    }

    /// A record arrives (stack.rs, `Port::Clock`). Its stamp is the gateway's mesh time.
    fn hears(&mut self, now: i64, r: WallRecord, sent_us: i64) {
        let sent = Some((sent_us / 1_000) as u32);
        if !self.wall.late(now, &r, sent) && self.wall.take(now, ME, r) {
            self.wall.stamped(sent);
        }
    }

    /// One pass of the loop task (clock_ffi.rs `lm_clock_mesh`, sched_ffi.rs). Mesh time is the
    /// lamp's own here.
    fn pass(&mut self, now: i64) {
        if let Some(r) = self.wall.rec {
            if self.offered.is_none_or(|(g, o, at)| (g, o) != (r.gen, r.origin) || now - at >= 10 * S) {
                self.offered = Some((r.gen, r.origin, now));
                let err = self.wall.err_now(now, 0).unwrap();
                if let Ok(Applied::Step { delta_us }) = self.clock.offer(Offer::new(Source::Mesh, now + r.wall_minus_mesh_us, now, err), now) {
                    self.steps.push(delta_us);
                }
            }
        }
        if let Some(utc) = self.clock.now_us(now) {
            let fired = &mut self.fired;
            self.rules.poll(utc.div_euclid(S), 2, &PosixTz::UTC, None, |f| fired.push((f.slot.id, f.at_s)));
        }
    }
}

fn record(gen: u32, origin: u16, ahead_us: i64, err_us: u32) -> WallRecord {
    WallRecord { gen, origin, wall_minus_mesh_us: T0 + ahead_us, err_us, source: 3, zone: Zone::UTC, time: Default::default(), place: Default::default() }
}

/// Today's 07:00 and 07:05 rules ran once each, and nothing ran twice for one instant. (Other runs
/// are the catch-up of what was due before the clock was known.)
fn once(l: &Lamp, what: &str) {
    for due in [(2, T0 / S + 60), (3, T0 / S + 360)] {
        assert_eq!(l.fired.iter().filter(|&&f| f == due).count(), 1, "{what}: {due:?} in {:?}", l.fired);
    }
    for (i, f) in l.fired.iter().enumerate() {
        assert!(!l.fired[..i].contains(f), "{what}: {f:?} twice in {:?}", l.fired);
    }
}

/// The user sets the clock right, and three seconds later the record from before comes in.
#[test]
fn an_old_record_that_comes_late_undoes_nothing() {
    let mut l = Lamp::new();
    for s in 0..600 {
        let now = s * S;
        match s {
            0 => l.hears(now, record(1, 0x1001, -3 * 3600 * S, 14_000), now),
            30 => l.hears(now, record(3, 0x1001, 0, 18_000), now),
            33 => l.hears(now, record(2, 0x1001, -3 * 3600 * S, 14_000), 28 * S),
            _ if s > 60 && s % 30 == 0 => l.hears(now, record(3 + s as u32 / 30, 0x1001, 0, 18_000 + s as u32), now),
            _ => {}
        }
        l.pass(now);
    }
    assert_eq!(l.steps, [3 * 3600 * S], "one step, to the user's time");
    once(&l, "");
}

/// Two gateways send every 30 s, their clocks apart by a little and by a lot, their errors
/// changing: the lamp settles on one, whichever it heard first.
#[test]
fn two_gateways_do_not_flip_a_lamp() {
    for apart in [5_000, 400_000, 2 * S, 40 * S, -40 * S] {
        for first in [0, 1] {
            let mut l = Lamp::new();
            let mut gen = [0u32, 7];
            for s in 0..900i64 {
                let now = s * S;
                if s % 15 == 0 {
                    let k = ((s / 15 + first) % 2) as usize;
                    gen[k] += 1;
                    let err = [16_041, 18_041, 15_040, 2_300, 39_000, 17_000, 90_000][(s / 15) as usize % 7];
                    l.hears(now, record(gen[k], [0x1001, 0x2002][k], [0, apart][k], err), now);
                }
                l.pass(now);
            }
            assert_eq!(l.wall.rec.map(|r| r.origin), Some(0x1001), "every lamp on the same one");
            assert!(l.steps.len() <= 1, "{apart} {first}: {:?}", l.steps);
            once(&l, &format!("{apart} {first}"));
        }
    }
}
