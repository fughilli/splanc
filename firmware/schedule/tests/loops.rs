//! Loop mode (docs/design/loop-mode.md): wire form and validation, time-based
//! position, the shuffle, the per-boundary planner, and loop rules in the
//! schedule's boot reconcile.

use ledmapper_clock::tz::PosixTz;
use ledmapper_schedule::loops::{
    self, decode, entry, header, order, position, LoopError, LoopInfo, Run, Timing, MAX_ENTRIES,
};
use ledmapper_schedule::{
    Action, Engine, Fire, Rule, Str, When, Writer, PART_ALL, PART_POWER, PART_SHOW,
};

const S: i64 = 1_000_000;

struct E<'a> {
    id: &'a str,
    dur: u32,
    fade: u32,
    kp: &'a str,
    uniforms: usize,
    bright: f32,
}

fn e(id: &str, dur: u32) -> E<'_> {
    E { id, dur, fade: 0, kp: "", uniforms: 0, bright: 0.0 }
}

fn body(id: u32, fade: u32, shuffle: bool, entries: &[E]) -> Vec<u8> {
    let mut b = vec![0u8; 8192];
    let n = {
        let mut w = Writer::new(&mut b);
        w.uint(1, u64::from(id));
        w.bytes(2, b"Evening");
        for x in entries {
            w.message(3, |w| {
                w.bytes(1, x.id.as_bytes());
                w.uint(2, u64::from(x.dur));
                w.uint(3, u64::from(x.fade));
                w.bytes(4, x.kp.as_bytes());
                for k in 0..x.uniforms {
                    w.message(5, |w| {
                        w.uint(1, k as u64);
                        w.bytes(2, &0.5f32.to_le_bytes());
                    });
                }
                w.float(6, x.bright);
            });
        }
        w.uint(4, u64::from(fade));
        w.uint(5, 1);
        w.uint(6, 1);
        w.uint(7, shuffle as u64);
        w.uint(8, 0xC0FFEE);
        assert!(!w.full);
        w.written()
    };
    b.truncate(n);
    b
}

fn info(durs: &[u32], shuffle: bool) -> LoopInfo {
    let mut i = LoopInfo { id: 7, n: durs.len() as u8, shuffle, seed: 42, ..LoopInfo::EMPTY };
    for (k, d) in durs.iter().enumerate() {
        i.timings[k] = Timing { duration_s: *d, fade_ms: 3000 };
    }
    i
}

#[test]
fn wire_round_trip_and_views() {
    let b = body(
        3,
        5000,
        false,
        &[
            E { kp: "warm", uniforms: 2, bright: 0.5, ..e("fx_embers", 240) },
            E { fade: 8000, ..e("fx_rain", 300) },
        ],
    );
    let i = decode(&b).unwrap();
    assert_eq!((i.id, i.n, i.curve, i.color_mode), (3, 2, 1, 1));
    assert_eq!(i.timings[0], Timing { duration_s: 240, fade_ms: 5000 }, "the loop's fade");
    assert_eq!(i.timings[1], Timing { duration_s: 300, fade_ms: 8000 }, "the entry's own");
    assert_eq!(i.cycle_us(), 540 * S);
    let h = header(&b).unwrap();
    assert_eq!((h.id, h.name, h.n_entries, h.seed), (3, &b"Evening"[..], 2, 0xC0FFEE));
    let e0 = entry(&b, 0).unwrap();
    assert_eq!((e0.effect_id, e0.keypoint, e0.brightness), (&b"fx_embers"[..], &b"warm"[..], 0.5));
    assert_eq!(e0.uniforms().count(), 2);
    assert_eq!(entry(&b, 1).unwrap().effect_id, b"fx_rain");
    assert!(entry(&b, 2).is_none());
    // The default fade with none set anywhere.
    let d = decode(&body(4, 0, false, &[e("a", 60)])).unwrap();
    assert_eq!(d.timings[0].fade_ms, loops::DEFAULT_FADE_MS);
}

#[test]
fn validation_bounds() {
    let bad = |b: &[u8]| decode(b).unwrap_err();
    assert_eq!(bad(&body(0, 0, false, &[e("a", 60)])), LoopError::BadId);
    assert_eq!(bad(&body(256, 0, false, &[e("a", 60)])), LoopError::BadId);
    assert_eq!(bad(&body(1, 0, false, &[])), LoopError::BadCount);
    let many: Vec<E> = (0..MAX_ENTRIES + 1).map(|_| e("a", 60)).collect();
    assert_eq!(bad(&body(1, 0, false, &many)), LoopError::BadCount);
    let full: Vec<E> = (0..MAX_ENTRIES).map(|_| e("a", 60)).collect();
    assert!(decode(&body(1, 0, false, &full)).is_ok());
    // Entry bounds: duration 10..86400, fade <= half the entry and <= 10 min, a keypoint
    // <= 32 B, <= 6 inline uniforms, brightness 0..1, an effect id 1..64 B.
    assert_eq!(bad(&body(1, 0, false, &[e("a", 9)])), LoopError::BadEntry(0));
    assert_eq!(bad(&body(1, 0, false, &[e("a", 60), e("b", 86_401)])), LoopError::BadEntry(1));
    assert!(decode(&body(1, 0, false, &[e("a", 86_400)])).is_ok());
    assert_eq!(bad(&body(1, 0, false, &[E { fade: 5001, ..e("a", 10) }])), LoopError::BadEntry(0));
    assert!(decode(&body(1, 0, false, &[E { fade: 5000, ..e("a", 10) }])).is_ok());
    // The loop's default fade is checked against every entry that uses it.
    assert_eq!(bad(&body(1, 6000, false, &[e("a", 10)])), LoopError::BadEntry(0));
    assert_eq!(bad(&body(1, 0, false, &[E { fade: 600_001, ..e("a", 86_400) }])), LoopError::BadEntry(0));
    let kp33 = "k".repeat(33);
    assert_eq!(bad(&body(1, 0, false, &[E { kp: &kp33, ..e("a", 60) }])), LoopError::BadEntry(0));
    let kp32 = "k".repeat(32);
    assert!(decode(&body(1, 0, false, &[E { kp: &kp32, ..e("a", 60) }])).is_ok());
    assert_eq!(bad(&body(1, 0, false, &[E { uniforms: 7, ..e("a", 60) }])), LoopError::BadEntry(0));
    assert!(decode(&body(1, 0, false, &[E { uniforms: 6, ..e("a", 60) }])).is_ok());
    assert_eq!(bad(&body(1, 0, false, &[E { bright: 1.5, ..e("a", 60) }])), LoopError::BadEntry(0));
    assert_eq!(bad(&body(1, 0, false, &[e("", 60)])), LoopError::BadEntry(0));
    let id65 = "x".repeat(65);
    assert_eq!(bad(&body(1, 0, false, &[e(&id65, 60)])), LoopError::BadEntry(0));
    assert_eq!(bad(&[0x08]), LoopError::Malformed);
}

#[test]
fn position_across_cycle_edges() {
    let i = info(&[10, 20, 30], false);
    let a = 1_000 * S;
    let p = |t: i64| position(&i, a, a + t).unwrap();
    assert_eq!((p(0).cycle, p(0).entry, p(0).start_us, p(0).end_us), (0, 0, a, a + 10 * S));
    assert_eq!(p(10 * S - 1).entry, 0);
    assert_eq!(p(10 * S).entry, 1);
    assert_eq!(p(29 * S).entry, 1);
    assert_eq!(p(30 * S).entry, 2);
    let edge = p(60 * S);
    assert_eq!((edge.cycle, edge.slot, edge.entry, edge.start_us), (1, 0, 0, a + 60 * S));
    assert_eq!(p(60 * S - 1).entry, 2);
    // Before the anchor: the first entry, starting at the anchor.
    let early = position(&i, a, a - 5 * S).unwrap();
    assert_eq!((early.cycle, early.entry, early.start_us), (0, 0, a));
    // One entry: always it.
    let one = info(&[10], false);
    for t in [0, 9 * S, 10 * S, 1_000_000 * S] {
        assert_eq!(position(&one, a, a + t).unwrap().entry, 0);
    }
    assert!(position(&LoopInfo::EMPTY, a, a).is_none());
}

#[test]
fn position_long_entries_and_no_overflow() {
    // 16 entries of a day each: a 16-day cycle, positions years out, extreme anchors.
    let i = info(&[86_400; 16], true);
    let a = 1_797_000_000 * S;
    let ten_years = 10 * 365 * 86_400 * S;
    let p = position(&i, a, a + ten_years).unwrap();
    assert!(p.start_us <= a + ten_years && a + ten_years < p.end_us);
    assert_eq!(p.end_us - p.start_us, 86_400 * S);
    assert!(position(&i, i64::MIN, i64::MAX).is_some());
    assert!(position(&i, i64::MAX, i64::MIN).is_some());
    assert!(position(&i, 0, i64::MAX).is_some());
}

#[test]
fn shuffle_is_a_stable_permutation_without_repeats() {
    for n in 3..=16usize {
        let durs = vec![10u32; n];
        for seed in [0u32, 1, 42, 0xdead_beef] {
            let mut i = info(&durs, true);
            i.seed = seed;
            let mut prev_last = None;
            for k in 0..200u64 {
                let o = order(&i, k);
                let mut seen = vec![false; n];
                for &x in &o[..n] {
                    assert!(!seen[x as usize], "n={n} seed={seed} k={k}: not a permutation");
                    seen[x as usize] = true;
                }
                assert_eq!(o, order(&i, k), "deterministic");
                if let Some(l) = prev_last {
                    assert_ne!(o[0], l, "n={n} seed={seed} k={k}: repeats the last entry");
                }
                prev_last = Some(o[n - 1]);
            }
        }
    }
    // Different seeds (and loop ids) give different orders; no shuffle is in order.
    let mut a = info(&[10; 8], true);
    let mut b = a;
    b.seed ^= 1;
    assert!((0..20).any(|k| order(&a, k) != order(&b, k)));
    a.shuffle = false;
    assert_eq!(&order(&a, 5)[..8], &[0, 1, 2, 3, 4, 5, 6, 7]);
    // Shuffled positions follow the order.
    let s = info(&[10; 5], true);
    let o = order(&s, 3);
    let base = 3 * 50 * S;
    for slot in 0..5 {
        assert_eq!(position(&s, 0, base + slot as i64 * 10 * S).unwrap().entry, o[slot]);
    }
}

#[test]
fn planner_stages_each_boundary_once_two_seconds_ahead() {
    let i = info(&[20, 20, 20], false);
    let a = 100 * S;
    let mut r = Run::new(i, a);
    // A start: the catch-up to the entry in force.
    let s = r.plan(a + 5 * S, 2 * S).unwrap();
    assert!(s.catch_up);
    assert_eq!((s.pos.entry, s.at_us), (0, a + 5 * S));
    assert_eq!(r.plan(a + 5 * S, 2 * S), None);
    assert_eq!(r.plan(a + 17 * S, 2 * S), None, "beyond the horizon");
    let b = r.plan(a + 18 * S, 2 * S).unwrap();
    assert!(!b.catch_up);
    assert_eq!((b.pos.entry, b.at_us, b.fade_ms), (1, a + 20 * S, 3000));
    for t in [18, 19, 20, 21, 30] {
        assert_eq!(r.plan(a + t * S, 2 * S), None, "t={t}: once per boundary");
    }
    assert_eq!(r.plan(a + 38 * S, 2 * S).unwrap().pos.entry, 2);
    let wrap = r.plan(a + 58 * S, 2 * S).unwrap();
    assert_eq!((wrap.pos.cycle, wrap.pos.entry, wrap.at_us), (1, 0, a + 60 * S));
}

#[test]
fn planner_catches_up_after_a_gap_and_rejoins() {
    let i = info(&[20, 20, 20], false);
    let mut r = Run::new(i, 0);
    r.plan(0, 2 * S).unwrap();
    // The loop task stalled past two boundaries: the entry in force, at once.
    let s = r.plan(45 * S, 2 * S).unwrap();
    assert!(s.catch_up);
    assert_eq!((s.pos.entry, s.at_us), (2, 45 * S));
    // A resume: back to the entry in force now (time position), at once.
    r.rejoin();
    let s = r.plan(70 * S, 2 * S).unwrap();
    assert!(s.catch_up);
    assert_eq!((s.pos.cycle, s.pos.entry), (1, 0));
}

#[test]
fn planner_live_hold_resumes_at_the_next_boundary() {
    let i = info(&[20, 20, 20], false);
    let mut r = Run::new(i, 0);
    r.plan(0, 2 * S).unwrap();
    // A hold over two boundaries: each passes without a step.
    assert_eq!(r.pass(10 * S), 0);
    assert_eq!(r.pass(21 * S), 1);
    assert_eq!(r.pass(25 * S), 0);
    assert_eq!(r.pass(41 * S), 1);
    // Hold over: nothing changes until the next boundary (no catch-up cut).
    assert_eq!(r.plan(45 * S, 2 * S), None);
    let s = r.plan(58 * S, 2 * S).unwrap();
    assert_eq!((s.pos.cycle, s.pos.entry, s.at_us, s.catch_up), (1, 0, 60 * S, false));
    // A boundary staged just before a hold stays staged (not counted as skipped).
    let mut r = Run::new(i, 0);
    r.plan(0, 2 * S).unwrap();
    r.plan(18 * S, 2 * S).unwrap();
    assert_eq!(r.pass(19 * S), 0);
    assert_eq!(r.pass(20 * S), 0);
}

#[test]
fn planner_one_entry_loop_never_restages() {
    let mut r = Run::new(info(&[10], false), 0);
    assert!(r.plan(0, 2 * S).is_some());
    for t in (1..200).map(|t| t * S) {
        assert_eq!(r.plan(t, 2 * S), None);
    }
}

#[test]
fn planner_start_ahead_waits_for_the_anchor() {
    // A mesh start anchored one second ahead: due at the anchor, not a catch-up.
    let mut r = Run::new(info(&[20, 20], false), 10 * S);
    let s = r.plan(9 * S, 2 * S).unwrap();
    assert_eq!((s.pos.entry, s.at_us, s.catch_up), (0, 10 * S, false));
    assert_eq!(r.plan(10 * S, 2 * S), None);
    assert_eq!(r.plan(28 * S, 2 * S).unwrap().at_us, 30 * S);
}

#[test]
fn a_lost_clock_leaves_the_boundaries_where_they_were() {
    // UTC -> uptime, which reads 5 000 s less: the next boundary comes at the same instant,
    // and the one after it.
    let i = info(&[20, 20, 20], false);
    let mut r = Run::new(i, 6_000 * S);
    r.plan(6_000 * S, 2 * S).unwrap();
    r.plan(6_019 * S, 2 * S).unwrap();
    r.shift(5_000 * S);
    assert_eq!(r.plan(1_019 * S, 2 * S), None, "handed out already");
    let s = r.plan(1_038 * S, 2 * S).unwrap();
    assert_eq!((s.at_us, s.pos.entry), (1_040 * S, 2));
}

#[test]
fn reanchor_keeps_the_entry_until_the_next_boundary() {
    // Running on uptime; a wall clock arrives: no step until the wall time line's next
    // boundary, which then lands on the wall position.
    let i = info(&[20, 20, 20], false);
    let mut r = Run::new(i, 0);
    r.plan(0, 2 * S).unwrap();
    let wall_anchor = -1_000 * S; // the run started long before this boot
    r.reanchor(wall_anchor, 5 * S);
    assert_eq!(r.plan(5 * S, 2 * S), None);
    let next = position(&i, wall_anchor, 5 * S).unwrap().end_us;
    let s = r.plan(next - S, 2 * S).unwrap();
    assert_eq!(s.at_us, next);
    assert_eq!(s.pos, position(&i, wall_anchor, next).unwrap());
}

// -- loop rules in the schedule -------------------------------------------------------

fn utc(day: i64, h: i64, m: i64) -> i64 {
    // 2026-12-01 00:00 UTC + day / h / m.
    1_796_083_200 + day * 86_400 + h * 3600 + m * 60
}

fn rule(id: u8, minute: u16, days: u8, action: Action) -> Rule {
    Rule { id, enabled: true, label: Str::EMPTY, when: When::local(minute, days), action, block: 9 }
}

fn start(loop_id: u8, power: bool) -> Action {
    Action::Loop { loop_id, stop: false, power, then_effect_id: Str::EMPTY }
}

fn stop(power: bool) -> Action {
    Action::Loop { loop_id: 0, stop: true, power, then_effect_id: Str::EMPTY }
}

fn boot(e: &mut Engine, now: i64) -> Vec<Fire> {
    let mut v = Vec::new();
    e.poll(now, 2, &PosixTz::UTC, None, |f| v.push(f));
    v
}

fn evening() -> Engine {
    // 19:00-23:30 daily: loop 3 with lamp power.
    let mut e = Engine::new();
    e.upsert(&rule(1, 19 * 60, 0, start(3, true))).unwrap();
    e.upsert(&rule(2, 23 * 60 + 30, 0, stop(true))).unwrap();
    e
}

#[test]
fn reconcile_starts_the_loop_at_its_rule_instant_after_a_3h_outage() {
    // Off at 19:00, back at 22:00: the start is in force, anchored at 19:00 (so the
    // position is the one a lamp that never went down shows), with its power.
    let mut e = evening();
    let f = boot(&mut e, utc(3, 22, 0));
    assert_eq!(f.len(), 1);
    assert!(f[0].catch_up);
    assert_eq!((f[0].slot.id, f[0].at_s, f[0].parts), (1, utc(3, 19, 0), PART_SHOW | PART_POWER));
    assert_eq!((f[0].slot.loop_id, f[0].slot.stop, f[0].slot.on), (3, false, true));
}

#[test]
fn reconcile_after_30h_and_outside_the_window() {
    // Back at 02:00, 30 h later: yesterday's 23:30 stop is the latest: the loop stays off.
    let mut e = evening();
    let f = boot(&mut e, utc(4, 2, 0));
    assert_eq!(f.len(), 1);
    assert_eq!((f[0].slot.id, f[0].slot.stop, f[0].at_s), (2, true, utc(3, 23, 30)));
    // Inside the next evening's window, the latest start wins.
    let mut e = evening();
    let f = boot(&mut e, utc(5, 20, 15));
    assert_eq!((f[0].slot.id, f[0].at_s), (1, utc(5, 19, 0)));
}

#[test]
fn overnight_window_runs_across_midnight() {
    // 22:00 start, 02:00 stop the next day: at 01:00 the run is in force from 22:00.
    let mut e = Engine::new();
    e.upsert(&rule(1, 22 * 60, 0, start(2, false))).unwrap();
    e.upsert(&rule(2, 2 * 60, 0, stop(false))).unwrap();
    let f = boot(&mut e, utc(3, 1, 0));
    assert_eq!((f[0].slot.id, f[0].at_s, f[0].parts), (1, utc(2, 22, 0), PART_SHOW));
    // And fires live on the boundaries afterwards.
    let mut v = Vec::new();
    e.poll(utc(3, 2, 0) - 1, 2, &PosixTz::UTC, None, |f| v.push(f));
    assert_eq!(v.len(), 1);
    assert_eq!((v[0].slot.id, v[0].catch_up, v[0].parts), (2, false, PART_ALL));
}

#[test]
fn an_effect_rule_or_a_power_rule_after_the_start_wins_its_part() {
    // An effect rule at 21:00 (after the 19:00 start) is what shows; the start still
    // owns the power part.
    let mut e = evening();
    e.upsert(&rule(3, 21 * 60, 0, Action::Effect { effect_id: Str::new("x").unwrap(), crossfade_ms: 0 }))
        .unwrap();
    let mut f = boot(&mut e, utc(3, 22, 0));
    f.sort_by_key(|f| f.slot.id);
    assert_eq!(f.len(), 2);
    assert_eq!((f[0].slot.id, f[0].parts), (1, PART_POWER));
    assert_eq!((f[1].slot.id, f[1].parts), (3, PART_SHOW));
    // A power-off rule at 20:00: the loop still runs (dark), the power stays off.
    let mut e = evening();
    e.upsert(&rule(4, 20 * 60, 0, Action::Power { on: false, duration_ms: 0 })).unwrap();
    let mut f = boot(&mut e, utc(3, 22, 0));
    f.sort_by_key(|f| f.slot.id);
    assert_eq!((f[0].slot.id, f[0].parts), (1, PART_SHOW));
    assert_eq!((f[1].slot.id, f[1].parts), (4, PART_POWER));
}

#[test]
fn dst_gap_and_overlap_at_a_0230_start() {
    // Europe/Berlin: 2027-03-28 02:30 doesn't exist (fires at 03:00 local = 01:00 UTC);
    // 2026-10-25 02:30 happens twice (fires once, the first: 00:30 UTC).
    let tz = PosixTz::parse("CET-1CEST,M3.5.0,M10.5.0/3").unwrap();
    let mut e = Engine::new();
    e.upsert(&rule(1, 2 * 60 + 30, 0, start(1, false))).unwrap();
    let gap_day = 1_806_192_000; // 2027-03-28 00:00 UTC
    let mut v = Vec::new();
    e.poll(gap_day + 6 * 3600, 2, &tz, None, |f| v.push(f));
    assert_eq!(v.len(), 1);
    assert_eq!(v[0].at_s, gap_day + 3600, "the first instant after the gap");
    let overlap_day = 1_792_886_400; // 2026-10-25 00:00 UTC
    let mut e = Engine::new();
    e.upsert(&rule(1, 2 * 60 + 30, 0, start(1, false))).unwrap();
    let mut v = Vec::new();
    e.poll(overlap_day + 6 * 3600, 2, &tz, None, |f| v.push(f));
    assert_eq!(v[0].at_s, overlap_day + 1800, "the first occurrence");
}
