//! The proven app writing a new loader (src/ldr_write.rs): the chain refuses a damaged block
//! before its sector is touched and resumes from it; the gates; the way out.

use splanc_ota::ldr_write::*;
use splanc_ota::manifest::{Manifest, FLAG_LOADER};

fn image(size: usize, seed: u8) -> Vec<u8> {
    (0..size).map(|i| (i as u8).wrapping_mul(31).wrapping_add(seed)).collect()
}

fn block(img: &[u8], i: u32) -> &[u8] {
    let s = i as usize * BLOCK;
    &img[s..(s + BLOCK).min(img.len())]
}

/// The stream a phone sends: (block, hash of the next record) for every block.
fn stream(img: &[u8]) -> Vec<(Vec<u8>, [u8; 32])> {
    let n = blocks(img.len() as u32);
    let mut hashes = vec![END; n as usize + 1];
    for i in (0..n).rev() {
        hashes[i as usize] = record_hash(block(img, i), &hashes[i as usize + 1]);
    }
    (0..n).map(|i| (block(img, i).to_vec(), hashes[i as usize + 1])).collect()
}

fn manifest(img: &[u8], version: u32) -> Manifest {
    Manifest {
        version,
        size: img.len() as u32,
        sha256: head_of(img.len() as u32, |i| block(img, i)),
        flags: FLAG_LOADER | FLAG_CHAIN,
        signature: [0; 64],
    }
}

/// A factory partition the writer erases and writes block by block.
struct Flash(Vec<u8>);
impl Flash {
    fn write(&mut self, i: u32, b: &[u8]) {
        let s = i as usize * BLOCK;
        self.0[s..s + BLOCK].fill(0xFF); // erase
        self.0[s..s + b.len()].copy_from_slice(b);
    }
}

#[test]
fn a_whole_image_goes_in_and_verifies() {
    let img = image(BLOCK * 7 + 1234, 3);
    let m = manifest(&img, 20);
    let mut c = Chain::start(&m).unwrap();
    let mut f = Flash(vec![0xAA; BLOCK * 8]);
    for (b, next) in stream(&img) {
        c.check(&b, &next).unwrap();
        f.write(c.next_block, &b);
        c.written(&next);
    }
    assert!(c.done());
    let written = head_of(m.size, |i| {
        let s = i as usize * BLOCK;
        &f.0[s..(s + BLOCK).min(m.size as usize)]
    });
    assert_eq!(written, m.sha256);
}

#[test]
fn a_damaged_block_is_refused_before_its_sector_is_touched_and_the_write_resumes() {
    let img = image(BLOCK * 5, 9);
    let m = manifest(&img, 20);
    let s = stream(&img);
    let mut c = Chain::start(&m).unwrap();
    let mut f = Flash(vec![0xAA; BLOCK * 5]);
    for (b, next) in &s[..2] {
        c.check(b, next).unwrap();
        f.write(c.next_block, b);
        c.written(next);
    }
    let before = f.0.clone();
    let mut bad = s[2].0.clone();
    bad[100] ^= 1;
    assert_eq!(c.check(&bad, &s[2].1), Err(Refused::BadBlock));
    let mut wrong_next = s[2].1;
    wrong_next[0] ^= 1;
    assert_eq!(c.check(&s[2].0, &wrong_next), Err(Refused::BadBlock));
    assert_eq!(f.0, before, "nothing written for a refused block");
    assert_eq!(c.next_block, 2);
    // A cut here: the record in NVS is `c`; the phone resends from block 2.
    let kept = c;
    let mut c = kept;
    for (b, next) in &s[2..] {
        c.check(b, next).unwrap();
        f.write(c.next_block, b);
        c.written(next);
    }
    assert!(c.done());
    assert_eq!(head_of(m.size, |i| block(&f.0, i)), m.sha256);
}

#[test]
fn a_cut_mid_sector_is_rewritten_from_that_block() {
    let img = image(BLOCK * 3, 1);
    let m = manifest(&img, 20);
    let s = stream(&img);
    let mut c = Chain::start(&m).unwrap();
    let mut f = Flash(vec![0xAA; BLOCK * 3]);
    c.check(&s[0].0, &s[0].1).unwrap();
    f.write(0, &s[0].0);
    c.written(&s[0].1);
    // Block 1 half written when the power went: next_block is still 1 (written() not reached).
    f.0[BLOCK..BLOCK + 100].copy_from_slice(&s[1].0[..100]);
    assert_ne!(head_of(m.size, |i| block(&f.0, i)), m.sha256, "a torn loader doesn't verify");
    for (b, next) in &s[1..] {
        c.check(b, next).unwrap();
        f.write(c.next_block, b);
        c.written(next);
    }
    assert_eq!(head_of(m.size, |i| block(&f.0, i)), m.sha256);
}

#[test]
fn lengths_and_the_end_of_the_chain() {
    let img = image(BLOCK * 2 + 10, 5);
    let m = manifest(&img, 20);
    let s = stream(&img);
    let c = Chain::start(&m).unwrap();
    assert_eq!(c.check(&s[0].0[..BLOCK - 1], &s[0].1), Err(Refused::BadLength));
    assert_eq!(c.check(&s[0].0, &END), Err(Refused::BadEnd));
    let mut c = c;
    for (b, next) in &s {
        c.check(b, next).unwrap();
        c.written(next);
    }
    assert_eq!(c.check(&s[2].0, &END), Err(Refused::Done));
    assert_eq!(s[2].1, END);
}

#[test]
fn only_chained_loader_images() {
    let img = image(BLOCK, 2);
    let mut m = manifest(&img, 20);
    m.flags = FLAG_LOADER;
    assert_eq!(Chain::start(&m), Err(Refused::NotALoader));
    m.flags = FLAG_CHAIN;
    assert_eq!(Chain::start(&m), Err(Refused::NotALoader));
}

#[test]
fn the_gates() {
    // Proven: three good starts and a stable one.
    assert_eq!(may_write(2, true, Link::Wifi, false), Err(Wait::NotProven));
    assert_eq!(may_write(3, false, Link::Wifi, false), Err(Wait::NotProven));
    assert_eq!(may_write(3, true, Link::Wifi, false), Ok(()));
    // 4 MB: Wi-Fi only; 8 MB: any way, a staged copy included.
    assert_eq!(may_write(3, true, Link::Bluetooth, false), Err(Wait::WifiOnly));
    assert_eq!(may_write(3, true, Link::Bluetooth, true), Ok(()));
    assert_eq!(may_write(9, true, Link::Staged, true), Ok(()));
}

#[test]
fn the_way_out_is_another_loader_write_never_the_app_slot() {
    // No app update while the loader doesn't verify; while it does, as before.
    assert!(!app_update_allowed(false));
    assert!(app_update_allowed(true));
    // Any signed chained loader at or above the floor, also another version than one that
    // failed, and as often as it takes (nothing counts attempts).
    let img = image(BLOCK, 4);
    for v in [20, 21, 25] {
        assert!(loader_acceptable(&manifest(&img, v), 20));
    }
    assert!(!loader_acceptable(&manifest(&img, 19), 20));
}

/// A record store that can fill up or fail: `room` successful puts left (None: unlimited).
struct Nvs {
    rec: Option<Record>,
    room: Option<u32>,
    puts: u32,
}
impl Nvs {
    fn new(room: Option<u32>) -> Nvs {
        Nvs { rec: None, room, puts: 0 }
    }
}
impl Store for Nvs {
    fn put(&mut self, r: &Record) -> Result<(), ()> {
        if let Some(n) = self.room.as_mut() {
            if *n == 0 {
                return Err(());
            }
            *n -= 1;
        }
        self.puts += 1;
        self.rec = Some(*r);
        Ok(())
    }
    fn get(&self) -> Option<Record> {
        self.rec
    }
}
impl Sectors for Flash {
    fn write(&mut self, i: u32, b: &[u8]) -> Result<(), ()> {
        Flash::write(self, i, b);
        Ok(())
    }
    fn hash(&mut self, i: u32, len: usize, h: &mut splanc_ota::sha256::Sha256) -> Result<(), ()> {
        let s = i as usize * BLOCK;
        h.update(&self.0[s..s + len]);
        Ok(())
    }
}

/// Feed the stream from the record's block on; stop at the first error.
fn feed(
    sess: &mut Session,
    s: &[(Vec<u8>, [u8; 32])],
    nvs: &mut Nvs,
    f: &mut Flash,
) -> Result<bool, Stop> {
    let mut done = false;
    while !done {
        let i = sess.rec.chain.next_block as usize;
        done = sess.block(&s[i].0, &s[i].1, nvs, f)?;
    }
    Ok(done)
}

#[test]
fn a_full_store_refuses_before_any_sector_is_erased() {
    let img = image(BLOCK * 4, 6);
    let m = manifest(&img, 20);
    let mut nvs = Nvs::new(Some(0));
    let f = Flash(vec![0xAA; BLOCK * 4]);
    assert_eq!(Session::begin(&m, &mut nvs).err(), Some(Stop::NoRecord));
    assert!(f.0.iter().all(|&b| b == 0xAA), "the old loader untouched");
    assert_eq!(nvs.get(), None);
}

#[test]
fn a_store_that_fills_up_mid_write_stops_and_the_write_resumes_from_the_record() {
    let img = image(BLOCK * 6 + 77, 8);
    let m = manifest(&img, 20);
    let s = stream(&img);
    for room in 1..=8u32 {
        // `room` puts succeed: the first is the record at the start, the rest one per block.
        let mut nvs = Nvs::new(Some(room));
        let mut f = Flash(vec![0xAA; BLOCK * 7]);
        let mut sess = Session::begin(&m, &mut nvs).unwrap();
        let r = feed(&mut sess, &s, &mut nvs, &mut f);
        if room >= 8 {
            assert_eq!(r, Ok(true));
            continue;
        }
        assert_eq!(r, Err(Stop::NoRecord), "room {room}");
        // The stored record lags the flash by one block at most.
        let kept = nvs.get().unwrap();
        assert_eq!(kept.stage, Stage::Writing);
        assert_eq!(kept.chain.next_block, room - 1);
        assert_eq!(loader_state(Some(&kept), false, false), Loader::Broken);
        // Room again (GC freed a page, or the next start): the same loader resumes from the
        // record, rewrites that block and finishes.
        nvs.room = None;
        let mut sess = Session::begin(&m, &mut nvs).unwrap();
        assert_eq!(sess.rec.chain.next_block, room - 1);
        assert_eq!(feed(&mut sess, &s, &mut nvs, &mut f), Ok(true));
        assert_eq!(head_of(m.size, |i| block(&f.0[..m.size as usize], i)), m.sha256);
    }
}

#[test]
fn a_store_that_fails_every_write_never_touches_flash() {
    let img = image(BLOCK * 3, 2);
    let m = manifest(&img, 20);
    let mut nvs = Nvs::new(Some(0));
    for _ in 0..5 {
        assert_eq!(Session::begin(&m, &mut nvs).err(), Some(Stop::NoRecord));
    }
    assert_eq!(nvs.puts, 0);
}

#[test]
fn a_different_loader_mid_write_starts_again_at_block_0_never_a_mix() {
    let a = image(BLOCK * 5, 1);
    let b = image(BLOCK * 5 + 300, 2);
    let (ma, mb) = (manifest(&a, 20), manifest(&b, 21));
    let (sa, sb) = (stream(&a), stream(&b));
    let mut nvs = Nvs::new(None);
    let mut f = Flash(vec![0xAA; BLOCK * 6]);
    let mut sess = Session::begin(&ma, &mut nvs).unwrap();
    for (blk, next) in &sa[..3] {
        sess.block(blk, next, &mut nvs, &mut f).unwrap();
    }
    // B's head arrives while A's record says block 3.
    let mut sess = Session::begin(&mb, &mut nvs).unwrap();
    assert_eq!(sess.rec.chain.next_block, 0);
    assert_eq!(sess.rec.head, mb.sha256);
    // A's next block is refused against B's chain: nothing of A goes in after this.
    assert_eq!(sess.block(&sa[3].0, &sa[3].1, &mut nvs, &mut f), Err(Stop::Refused(Refused::BadBlock)));
    assert_eq!(feed(&mut sess, &sb, &mut nvs, &mut f), Ok(true));
    assert_eq!(head_of(mb.size, |i| block(&f.0[..mb.size as usize], i)), mb.sha256);
    // And A again after B is written is a new write too, from block 0.
    let sess = Session::begin(&ma, &mut nvs).unwrap();
    assert_eq!((sess.rec.chain.next_block, sess.rec.stage), (0, Stage::Writing));
}

#[test]
fn a_flash_that_doesnt_verify_after_the_last_block_starts_over() {
    let img = image(BLOCK * 3, 4);
    let m = manifest(&img, 20);
    let s = stream(&img);
    let mut nvs = Nvs::new(None);
    let mut f = Flash(vec![0xAA; BLOCK * 3]);
    let mut sess = Session::begin(&m, &mut nvs).unwrap();
    sess.block(&s[0].0, &s[0].1, &mut nvs, &mut f).unwrap();
    sess.block(&s[1].0, &s[1].1, &mut nvs, &mut f).unwrap();
    f.0[10] ^= 0x40; // block 0 changed under us
    assert_eq!(sess.block(&s[2].0, &s[2].1, &mut nvs, &mut f), Err(Stop::NotVerified));
    assert_eq!(nvs.get().unwrap().chain.next_block, 0);
    assert_eq!(feed(&mut sess, &s, &mut nvs, &mut f), Ok(true));
}

#[test]
fn written_is_not_proven_and_only_a_usable_loader_is_handed_over_to() {
    let img = image(BLOCK * 2, 7);
    let m = manifest(&img, 20);
    let s = stream(&img);
    let mut nvs = Nvs::new(None);
    let mut f = Flash(vec![0xAA; BLOCK * 2]);
    assert_eq!(loader_state(None, true, false), Loader::Usable, "the loader the lamp came with");
    let mut sess = Session::begin(&m, &mut nvs).unwrap();
    // A record, nothing written yet: the old loader is still in place.
    assert_eq!(loader_state(nvs.get().as_ref(), true, false), Loader::Usable);
    assert_eq!(sess.proven(&mut nvs), Err(Stop::Refused(Refused::NotALoader)));
    sess.block(&s[0].0, &s[0].1, &mut nvs, &mut f).unwrap();
    assert_eq!(loader_state(nvs.get().as_ref(), true, false), Loader::Broken, "half written");
    assert_eq!(feed(&mut sess, &s, &mut nvs, &mut f), Ok(true));
    let r = nvs.get().unwrap();
    assert_eq!(r.stage, Stage::Written);
    assert_eq!(loader_state(Some(&r), true, false), Loader::Unproven);
    assert!(!ldr_ok(Loader::Unproven), "verifies, not yet started here");
    assert_eq!(loader_state(Some(&r), true, true), Loader::Failed);
    // A resume of a written loader writes nothing more.
    let mut again = Session::begin(&m, &mut nvs).unwrap();
    assert_eq!(again.block(&s[0].0, &s[0].1, &mut nvs, &mut f), Err(Stop::Refused(Refused::Done)));
    sess.proven(&mut nvs).unwrap();
    assert!(ldr_ok(loader_state(nvs.get().as_ref(), true, false)));
    assert_eq!(loader_state(nvs.get().as_ref(), false, false), Loader::Broken);
}

#[test]
fn without_a_loader_in_place_any_link_may_write_one_with_one_only_the_usual_rules() {
    for st in [Loader::Failed, Loader::Broken] {
        assert_eq!(may_write_loader(st, 0, false, Link::Bluetooth, false), Ok(()), "{st:?}");
    }
    for st in [Loader::Usable, Loader::Unproven] {
        // 4 MB: starting over Bluetooth stays forbidden.
        assert_eq!(may_write_loader(st, 3, true, Link::Bluetooth, false), Err(Wait::WifiOnly));
        assert_eq!(may_write_loader(st, 3, true, Link::Wifi, false), Ok(()));
        assert_eq!(may_write_loader(st, 2, true, Link::Wifi, false), Err(Wait::NotProven));
        assert_eq!(may_write_loader(st, 3, true, Link::Bluetooth, true), Ok(()), "8 MB");
    }
}

#[test]
fn forgetting_wifi_waits_only_while_there_is_no_loader_in_place() {
    assert!(forget_wifi_waits(Loader::Broken));
    assert!(forget_wifi_waits(Loader::Failed));
    assert!(!forget_wifi_waits(Loader::Usable));
    assert!(!forget_wifi_waits(Loader::Unproven));
}

#[test]
fn proving_visits_in_order_dark_then_the_users_update_then_overdue() {
    let dark = Moment { dark: true, ..Default::default() };
    assert_eq!(probe_now(Loader::Unproven, &dark, false), Some(Chance::Dark));
    for st in [Loader::Usable, Loader::Failed, Loader::Broken] {
        assert_eq!(probe_now(st, &dark, true), None, "{st:?}");
    }
    let used = Moment { dark: true, in_use: true, ..Default::default() };
    assert_eq!(probe_now(Loader::Unproven, &used, false), None, "dark, but an app or a cue");
    let upd = Moment { update_started: true, in_use: true, auto_visits: 9, ..Default::default() };
    assert_eq!(probe_now(Loader::Unproven, &upd, false), Some(Chance::Update), "always on the user's update");
    let spent = Moment { dark: true, auto_visits: AUTO_VISITS, ..Default::default() };
    assert_eq!(probe_now(Loader::Unproven, &spent, true), None, "automatic visits used up");
    // (c): a lamp that always plays, 24 h without a chance; off until measured.
    let busy = Moment { in_use: true, since_chance_ms: OVERDUE_MS, ..Default::default() };
    assert!(!OVERDUE_ENABLED);
    assert_eq!(probe_now(Loader::Unproven, &busy, OVERDUE_ENABLED), None);
    assert_eq!(probe_now(Loader::Unproven, &busy, true), Some(Chance::Overdue));
    let early = Moment { since_chance_ms: OVERDUE_MS - 1, ..busy };
    assert_eq!(probe_now(Loader::Unproven, &early, true), None);
    let member = Moment { mesh_member: true, mesh_turn: false, ..busy };
    assert_eq!(probe_now(Loader::Unproven, &member, true), None, "another member's turn");
    let turn = Moment { mesh_turn: true, ..member };
    assert_eq!(probe_now(Loader::Unproven, &turn, true), Some(Chance::Overdue));
}

/// The lamp as the app sees it, for the dead-end search below.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
struct World {
    state: Loader,
    good_starts: u8,
    big_flash: bool,
    wifi: bool, // the stored network is there (else Bluetooth only)
    auto_visits: u8,
}

/// What the user (or the lamp) can do wirelessly from `w`, and where each leads. `good`:
/// the loader written works on this board; a known-good older one always does.
fn moves(w: World) -> Vec<(&'static str, World)> {
    let mut out = Vec::new();
    let link = if w.wifi { Link::Wifi } else { Link::Bluetooth };
    // An app update offer.
    match app_update_way(w.state) {
        UpdateWay::Go => out.push(("update", World { state: Loader::Usable, ..w })),
        UpdateWay::ProveFirst => {
            out.push(("prove: starts", World { state: Loader::Usable, ..w }));
            out.push(("prove: fails", World { state: Loader::Failed, ..w }));
            out.push(("prove: power cut", w));
        }
        UpdateWay::WriteLoader => {}
    }
    // Write a loader (the same release, or an older one known to be good).
    if may_write_loader(w.state, w.good_starts, true, link, w.big_flash).is_ok() {
        out.push(("write: cut", World { state: Loader::Broken, ..w }));
        out.push(("write: done", World { state: Loader::Unproven, auto_visits: 0, ..w }));
        // The lamp's own loader (noted before the first write) back: it has run here.
        out.push(("write own: done", World { state: Loader::Usable, ..w }));
    }
    // Time: starts accumulate, the lamp goes dark now and then.
    if w.good_starts < GOOD_STARTS {
        out.push(("a good start", World { good_starts: w.good_starts + 1, ..w }));
    }
    let dark = Moment { dark: true, auto_visits: w.auto_visits, ..Default::default() };
    if probe_now(w.state, &dark, false) == Some(Chance::Dark) {
        out.push(("dark visit: no answer", World { auto_visits: w.auto_visits + 1, ..w }));
        out.push(("dark visit: starts", World { state: Loader::Usable, ..w }));
    }
    out
}

#[test]
fn no_state_ends_in_a_cable() {
    // From every state, on 4 and 8 MB, with and without the stored network, some sequence
    // of wireless moves reaches an app update that goes through (Go), the "prove: fails"
    // branch included: a loader that fails here is replaced by the lamp's own one (it has run
    // here, so it is in place at once, no visit needed).
    use std::collections::{HashSet, VecDeque};
    let mut checked = 0;
    for state in [Loader::Usable, Loader::Unproven, Loader::Failed, Loader::Broken] {
        for good_starts in 0..=GOOD_STARTS {
            for big_flash in [false, true] {
                for wifi in [false, true] {
                    for auto_visits in 0..=AUTO_VISITS {
                        let start = World { state, good_starts, big_flash, wifi, auto_visits };
                        let mut seen = HashSet::from([start]);
                        let mut q = VecDeque::from([start]);
                        let mut ok = false;
                        while let Some(w) = q.pop_front() {
                            if app_update_way(w.state) == UpdateWay::Go {
                                ok = true;
                                break;
                            }
                            for (_, n) in moves(w) {
                                if seen.insert(n) {
                                    q.push_back(n);
                                }
                            }
                        }
                        assert!(ok, "dead end from {start:?}");
                        checked += 1;
                    }
                }
            }
        }
    }
    assert_eq!(checked, 4 * 4 * 2 * 2 * 4);
}

#[test]
fn the_record_survives_its_stored_form() {
    let img = image(BLOCK * 3 + 5, 1);
    let m = manifest(&img, 20);
    let mut nvs = Nvs::new(None);
    let sess = Session::begin(&m, &mut nvs).unwrap();
    for stage in [Stage::Writing, Stage::Written, Stage::Proven] {
        let r = Record { stage, ..sess.rec };
        assert_eq!(Record::decode(&r.encode()), Some(r));
    }
    let mut b = sess.rec.encode();
    b[76] = 9;
    assert_eq!(Record::decode(&b), None);
    assert_eq!(Record::decode(&b[..10]), None);
}

#[test]
fn only_c6_loaders() {
    let img = image(BLOCK, 4);
    let mut m = manifest(&img, 20);
    m.flags |= (splanc_ota::manifest::BOARD_P4 as u32) << splanc_ota::manifest::BOARD_SHIFT;
    assert!(!loader_acceptable(&m, 0));
}

/// A user's "restart into the updater" with a written loader not started here yet: the visit
/// proves it and the lamp stays (it no longer answers loader_unproven). Both outcomes of the
/// visit come back to the app with a reason, never a dead end.
#[test]
fn restart_into_the_updater_proves_a_written_loader_and_stays() {
    assert_eq!(recovery_way(Loader::Usable), RecoveryWay::Stay);
    assert_eq!(recovery_way(Loader::Unproven), RecoveryWay::ProveAndStay);
    assert_eq!(recovery_way(Loader::Failed), RecoveryWay::Refuse);
    assert_eq!(recovery_way(Loader::Broken), RecoveryWay::Refuse);
    // Proven: the stay simply ended. Not proven: the app says why.
    assert_eq!(after_stay_visit(Loader::Usable), None);
    assert_eq!(after_stay_visit(Loader::Unproven), Some("loader_not_proven"));
    assert_eq!(after_stay_visit(Loader::Failed), Some("loader_failed_here"));
    // The C side reads the same.
    assert_eq!(ota_ldrw_recovery_way(Loader::Unproven as u8), 1);
    assert!(ota_ldrw_after_stay_visit(Loader::Usable as u8).is_null());
    let why = unsafe { core::ffi::CStr::from_ptr(ota_ldrw_after_stay_visit(Loader::Unproven as u8)) };
    assert_eq!(why.to_str().unwrap(), "loader_not_proven");
}
