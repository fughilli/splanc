//! Exhaustive reachability of the memory-mode state machine: BFS from every
//! boot state over every event visits ALL reachable states (explicit-state
//! model checking), then asserts the invariants and the RAM budget in each.
//! `--nocapture` prints the per-state live-bytes table and the worst states.

use std::collections::{BTreeMap, BTreeSet, VecDeque};

use ledmapper_sysmode::{
    components, cost, frontend_components, frontend_heap, heap_bytes, is_quiescent, live_bytes, live_bytes_at,
    step, step_in, Activity, Ble, Event, Profile, SysMode, Wifi,
};

const BOOTS: [SysMode; 2] = [SysMode::BOOT_UNPROVISIONED, SysMode::BOOT_RESTORED];

/// Every reachable state of the plain player -> one (predecessor, event) that first reached it.
fn explore() -> BTreeMap<SysMode, Option<(SysMode, Event)>> {
    explore_in(Profile::Player)
}

fn explore_in(p: Profile) -> BTreeMap<SysMode, Option<(SysMode, Event)>> {
    let mut seen = BTreeMap::new();
    let mut q = VecDeque::new();
    // The front end holds no map or effect of its own to restore: it boots idle
    // (stored credentials arrive as WiredCredentials, as on the player).
    let boots: &[SysMode] = match p {
        Profile::Player => &BOOTS,
        Profile::FrontEnd { .. } => &[SysMode::BOOT_UNPROVISIONED],
    };
    for &b in boots {
        seen.insert(b, None);
        q.push_back(b);
    }
    while let Some(s) = q.pop_front() {
        for e in Event::ALL {
            if let Ok(n) = step_in(p, s, e) {
                if !seen.contains_key(&n) {
                    seen.insert(n, Some((s, e)));
                    q.push_back(n);
                }
            }
        }
    }
    seen
}

/// The shortest event trace from a boot state to `s` (for failure messages).
fn trace(seen: &BTreeMap<SysMode, Option<(SysMode, Event)>>, mut s: SysMode) -> Vec<Event> {
    let mut t = Vec::new();
    while let Some(Some((prev, e))) = seen.get(&s) {
        t.push(*e);
        s = *prev;
    }
    t.reverse();
    t
}

fn worst(
    seen: &BTreeMap<SysMode, Option<(SysMode, Event)>>,
    f: fn(SysMode) -> usize,
) -> (SysMode, usize) {
    seen.keys().map(|&s| (s, f(s))).max_by_key(|x| x.1).unwrap()
}

fn describe(s: SysMode) -> String {
    let parts: Vec<String> = components(s).map(|c| format!("{}={}", c.name, c.bytes)).collect();
    format!("{s:?}\n    {}", parts.join(" + "))
}

#[test]
fn invariants_hold_in_every_reachable_state() {
    let seen = explore();
    for &s in seen.keys() {
        let why = || format!("state {s:?} via {:?}", trace(&seen, s));
        // A wss session needs the network; video needs the wss transport.
        assert!(s.wss == 0 || s.wifi == Wifi::Joined, "{}", why());
        assert!(s.wss <= 1, "the player serves one session: {}", why());
        if let Activity::Effect { video, deck_b } = s.activity {
            assert!(!video || s.wss > 0, "video without wss: {}", why());
            // The aux region holds ONE of video / deck B (ffi.rs FxAux).
            assert!(!(video && deck_b), "video and deck B share the aux region: {}", why());
            if deck_b {
                assert!(step(s, Event::VideoStart).is_err(), "{}", why());
            }
        }
        // Upload and an effect never coexist (product decision): the activity
        // is ONE value, and loading an effect mid-upload is refused.
        if s.activity == Activity::Upload {
            assert!(step(s, Event::FxLoad).is_err(), "{}", why());
            assert!(!s.map, "the old map is invalid during an upload: {}", why());
            // A running upload needs a live transport.
            assert!(s.wss > 0 || s.ble == Ble::Connected, "orphaned upload: {}", why());
        }
    }
}

/// PR-38: BLE and wss coexist. A central can connect while a wss session is
/// live, a session can open with BLE up, and the state where both carry
/// traffic at once is reachable — so every budget below includes it.
#[test]
fn ble_and_wss_coexist() {
    rr::verifies!("PR-38");
    let seen = explore();
    let both: Vec<&SysMode> =
        seen.keys().filter(|s| s.wss > 0 && s.ble == Ble::Connected).collect();
    assert!(!both.is_empty(), "no reachable state serves a BLE central beside wss");
    for &s in seen.keys() {
        if s.wss > 0 && s.ble == Ble::Advertising {
            assert_eq!(
                step(s, Event::BleConnect).map(|n| (n.wss, n.ble)),
                Ok((s.wss, Ble::Connected)),
                "a central must be able to connect during a wss session: {s:?}"
            );
        }
        if s.wifi == Wifi::Joined && s.wss == 0 {
            let n = step(s, Event::WssOpen).expect("wss opens with BLE up");
            assert_eq!(n.wss, 1, "{s:?}");
        }
    }
}

#[test]
fn every_state_can_return_to_quiescent() {
    let seen = explore();
    // Reverse search: the set of states from which a quiescent one is reachable.
    let mut good: BTreeSet<SysMode> = seen.keys().copied().filter(|&s| is_quiescent(s)).collect();
    assert!(!good.is_empty());
    loop {
        let before = good.len();
        for &s in seen.keys() {
            if !good.contains(&s)
                && Event::ALL.iter().any(|&e| step(s, e).is_ok_and(|n| good.contains(&n)))
            {
                good.insert(s);
            }
        }
        if good.len() == before {
            break;
        }
    }
    for &s in seen.keys() {
        assert!(good.contains(&s), "stuck in {s:?} via {:?}", trace(&seen, s));
    }
}

/// Today's layout: every static component is resident, so only the heap part
/// varies by state. The worst reachable heap state must be the one the
/// `ram_audit` HITL scenario measured (else the gate isn't exercising the worst
/// case), and it must fit what was measured as heap + still free there.
#[test]
fn todays_heap_worst_case_is_the_measured_one() {
    let seen = explore();
    let (s, bytes) = worst(&seen, heap_bytes);
    assert_eq!(
        bytes,
        cost::HEAP_AT_MIN,
        "the worst reachable heap state differs from the HITL-measured minimum state:\n  {}\n  via {:?}",
        describe(s),
        trace(&seen, s)
    );
    assert!(bytes <= cost::HEAP_AT_MIN + cost::MIN_FREE_MEASURED);
}

/// Region layout: the mode-dependent components share the budget and only the
/// live set counts.
#[test]
fn live_set_fits_the_budget() {
    println!("BUDGET (mode-dependent RAM, today's footprint + measured free) = {} B", cost::BUDGET);
    let seen = explore();
    println!("\n{} reachable states", seen.len());
    let mut rows: Vec<(usize, SysMode)> = seen.keys().map(|&s| (live_bytes(s), s)).collect();
    rows.sort();
    for (b, s) in &rows {
        println!("  {b:7} B  heap {:6} B  {s:?}", heap_bytes(*s));
    }
    let (s, bytes) = worst(&seen, live_bytes);
    println!(
        "worst live set: {bytes} B ({} B headroom)\n  {}\n  via {:?}",
        cost::BUDGET as i64 - bytes as i64,
        describe(s),
        trace(&seen, s)
    );
    for &st in seen.keys() {
        assert!(
            live_bytes(st) <= cost::BUDGET,
            "{st:?} needs {} B > budget {} B, via {:?}",
            live_bytes(st),
            cost::BUDGET,
            trace(&seen, st)
        );
    }
    // Pinned: a cost-table or transition change that moves these is a reviewed
    // budget change, not an accident.
    assert_eq!((seen.len(), bytes), (PINNED_STATES, PINNED_WORST));
    // Today's layout pays for every static at once plus the worst heap state;
    // the union layout pays only for the worst live set.
    let today = cost::ALL_MODE_STATICS + cost::HEAP_AT_MIN;
    println!(
        "\ntoday's layout holds {today} B for these components; a mode-union layout needs \
         {PINNED_WORST} B"
    );
}

// +3,072 B: FX_LED_ROOM (multi-fixture room-frame cache, #280).
// +4,096 B: the topology arena ARENA_MEM grew 8 -> 12 KB (exact-size decode, #291).
// fx-keypoints: deck B + the video/deck-B aux union (16 more states) and the
// keypoint statics (+6,594 B in the worst live set).
// Per-LED buffers sized at boot for the configured strip (pinned at the default
// 512 LEDs): the map store 31,776 -> 22,096 (FX_LED_TOPO packed 20 -> 10 B/LED,
// FX_LED_POS 12 -> 9 B/LED, FX_LED_ROOM dropped) and the LED frame (render +
// PARLIO buffers, now a modeled component) 6,152 -> 6,184: worst 164,975 ->
// 161,479 B (headroom 65,974 B).
// #400: the 512 B OSC_SHADOW is gone (OSC writes only the components it names):
// 161,479 -> 160,967 B.
// Boot-heap reclaim: FX_JIT_TARGETS is a bitset (1,025 -> 132 B): 160,967 -> 160,074 B.
const PINNED_STATES: usize = 73;
const PINNED_WORST: usize = 160_074;

/// The largest config (1024 + 1024 LEDs): the boot-sized buffers grow with it
/// and the worst state must still fit the budget; the headroom left there is
/// the max-config cost (docs/design/ram-budget.md "LED capacity").
/// 208,775 B: 18,678 B of modeled headroom in the worst state (BLE central +
/// wss + video + map); -512 B with #400's OSC_SHADOW removal; -893 B with the
/// FX_JIT_TARGETS bitset (207,882 B).
const PINNED_WORST_AT_MAX: usize = 207_882;

#[test]
fn the_max_led_config_still_fits_the_budget() {
    let seen = explore();
    let (s, bytes) = worst(&seen, |st| live_bytes_at(st, cost::MAX_LEDS));
    println!(
        "worst live set at {} LEDs: {bytes} B ({} B headroom)\n  {}",
        cost::MAX_LEDS,
        cost::BUDGET as i64 - bytes as i64,
        describe(s)
    );
    assert!(
        bytes <= cost::BUDGET,
        "{} LEDs need {bytes} B > budget {}",
        cost::MAX_LEDS,
        cost::BUDGET
    );
    assert_eq!(bytes, PINNED_WORST_AT_MAX);
    // Each LED of configuration costs ~31 B of the budget, nothing more.
    let per_led = (live_bytes_at(s, cost::MAX_LEDS) - live_bytes_at(s, cost::DEFAULT_LEDS))
        / (cost::MAX_LEDS - cost::DEFAULT_LEDS);
    assert_eq!(per_led, 31);
}

// -- the P4 + C6 build's C6 front end (docs/design/p4-c6-split.md §4.3.1) ----------

/// The front end's session cap: //firmware/player_app:BUILD.bazel _FRONTEND_SESSIONS.
const FRONTEND_SESSIONS: u8 = 2;

fn frontend_worst(sessions: u8) -> (SysMode, usize, BTreeMap<SysMode, Option<(SysMode, Event)>>) {
    let seen = explore_in(Profile::FrontEnd { sessions });
    let (s, b) = seen.keys().map(|&s| (s, frontend_heap(sessions, s))).max_by_key(|x| x.1).unwrap();
    (s, b, seen)
}

fn frontend_headroom(sessions: u8) -> isize {
    let (_, worst, _) = frontend_worst(sessions);
    cost::frontend::idle_free(sessions) - cost::frontend::FLOOR as isize - worst as isize
}

/// The per-session static cost the model derives the cap from reproduces the
/// one-session image's measured idle heap (to the allocator's block overhead).
#[test]
fn frontend_per_session_cost_matches_the_bench() {
    let predicted = cost::frontend::idle_free(1);
    let measured = cost::frontend::IDLE_FREE_1_MEASURED as isize;
    assert!((predicted - measured).abs() <= 256, "model {predicted} B vs measured {measured} B");
}

/// Every front-end state: sessions within the cap, only with Wi-Fi joined, every
/// session can close again, and a full house refuses the next client.
#[test]
fn frontend_sessions_stay_within_the_cap() {
    for sessions in [1u8, 2, 4] {
        let p = Profile::FrontEnd { sessions };
        let seen = explore_in(p);
        assert!(seen.keys().any(|s| s.wss == sessions), "{sessions} sessions reachable");
        for &s in seen.keys() {
            assert!(s.wss <= sessions && (s.wss == 0 || s.wifi == Wifi::Joined), "{s:?}");
            assert_eq!(s.activity, Activity::Idle, "the front end runs no LED activity: {s:?}");
            if s.wss == sessions {
                assert!(step_in(p, s, Event::WssOpen).is_err(), "a full front end refuses: {s:?}");
            }
            if s.wss > 0 {
                assert_eq!(step_in(p, s, Event::WssClose).map(|n| n.wss), Ok(s.wss - 1));
            }
        }
        // BLE coexists with every session count (PR-38).
        assert!(seen.keys().any(|s| s.wss == sessions && s.ble == Ble::Connected));
    }
}

/// THE gate: no reachable state of the shipped front end (FRONTEND_SESSIONS)
/// takes its heap below the floor. Every reachable state, not just the worst.
#[test]
fn frontend_heap_never_exhausts() {
    let (s, worst, seen) = frontend_worst(FRONTEND_SESSIONS);
    let avail = cost::frontend::idle_free(FRONTEND_SESSIONS) - cost::frontend::FLOOR as isize;
    println!(
        "front end, {FRONTEND_SESSIONS} sessions: {} reachable states, idle free {} B, floor {} B, \
         worst {worst} B in {s:?} via {:?}, headroom {} B",
        seen.len(),
        cost::frontend::idle_free(FRONTEND_SESSIONS),
        cost::frontend::FLOOR,
        trace(&seen, s),
        avail - worst as isize
    );
    for &st in seen.keys() {
        let need = frontend_heap(FRONTEND_SESSIONS, st) as isize;
        let parts: Vec<String> =
            frontend_components(FRONTEND_SESSIONS, st).map(|c| format!("{}={}", c.name, c.bytes)).collect();
        assert!(need <= avail, "{st:?} needs {need} B > {avail} B ({}) via {:?}", parts.join(" + "), trace(&seen, st));
    }
    // Pinned: a cost or transition change that moves these is a reviewed change.
    assert_eq!((seen.len(), worst), (FRONTEND_PINNED_STATES, FRONTEND_PINNED_WORST));
}

/// The shipped cap fits, and what the relay's freed RAM would allow: the largest
/// session count whose every reachable state keeps the floor. (The pure-relay front
/// end, #607, left room for more than two; raising the cap is its own reviewed change,
/// with a bench run at the new N.)
#[test]
fn frontend_cap_fits_and_the_model_knows_the_largest() {
    assert!(frontend_headroom(FRONTEND_SESSIONS) >= 0);
    let largest = (1u8..=8).take_while(|&n| frontend_headroom(n) >= 0).last().unwrap_or(0);
    println!("front end: the largest session count that fits is {largest}");
    assert!(largest >= FRONTEND_SESSIONS);
    assert_eq!(largest, FRONTEND_PINNED_LARGEST, "the model's largest N moved: a reviewed change");
}

// Two sessions, 10 states (Wi-Fi x BLE, sessions 0..=2 once joined). The worst is the
// provisioning join with the Improv central connected (scan transient + BLE link); with
// sessions it is both mid-handshake beside a central: the BLE link + one record buffer
// past the region's three slots, 10,788 B.
const FRONTEND_PINNED_STATES: usize = 10;
const FRONTEND_PINNED_WORST: usize = 13_764 + 3_876;
// With the pure relay's idle heap, five sessions would keep the floor in every state (six
// would not: 46,820 B idle against the floor and four handshakes' record spill).
const FRONTEND_PINNED_LARGEST: u8 = 5;
