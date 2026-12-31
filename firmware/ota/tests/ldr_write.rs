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

// -- #2501 review: the record against the partition, the way back, and what proves a loader --

fn head(f: &Flash, size: u32) -> [u8; 32] {
    head_of(size, |i| block(&f.0[..size as usize], i))
}

/// The partition as the app sees it: `verifies` stands for the image check (a torn image fails
/// it), heads are read from the fake flash.
fn fix(nvs: &Nvs, f: &Flash, own: Option<([u8; 32], u32)>, verifies: bool) -> Fix {
    reconcile(nvs.get().as_ref(), own, &mut || verifies, &mut |size| Some(head(f, size)))
}

#[test]
fn a_failed_store_after_block_0_is_judged_again_never_left_usable() {
    // Review point 1: the first store after block 0 fails. Sector 0 is already rewritten, the
    // record still says block 0. The app used to keep its "usable" from before the write.
    let old = image(BLOCK * 3, 1);
    let img = image(BLOCK * 3, 9);
    let m = manifest(&img, 20);
    let s = stream(&img);
    let mut nvs = Nvs::new(Some(1)); // the record at the start, then nothing
    let mut f = Flash(old.clone());
    let own = Some((head(&f, old.len() as u32), old.len() as u32));
    let mut sess = Session::begin(&m, &mut nvs).unwrap();
    let r = sess.block(&s[0].0, &s[0].1, &mut nvs, &mut f);
    assert_eq!(r, Err(Stop::NoRecord));
    assert_eq!(nvs.get().unwrap().chain.next_block, 0, "the record lags: still block 0");
    assert_ne!(&f.0[..BLOCK], &old[..BLOCK], "sector 0 was rewritten");
    // The old rule (keep what it was) would have handed an update to a torn loader.
    assert_eq!(app_update_way(Loader::Usable), UpdateWay::Go);
    let after = loader_after_block(r, Loader::Usable);
    assert_eq!(after, None, "judged again from the partition");
    // Judged again: not the own loader any more, and the image doesn't verify.
    assert_eq!(fix(&nvs, &f, own, false), Fix::Torn);
    let state = loader_state(nvs.get().as_ref(), false, false);
    assert_eq!(state, Loader::Broken);
    assert_eq!(app_update_way(state), UpdateWay::WriteLoader);
    // A flash error before the erase leaves the own loader: usable after all.
    let f2 = Flash(old.clone());
    assert_eq!(fix(&nvs, &f2, own, true), Fix::Keep);
    // The C mapping: a store or flash failure says judge, a refused block keeps the state.
    assert_eq!(ota_ldrw_after_block(LDRW_NO_RECORD, 0), OTA_LDRW_JUDGE);
    assert_eq!(ota_ldrw_after_block(LDRW_FLASH, 0), OTA_LDRW_JUDGE);
    assert_eq!(ota_ldrw_after_block(LDRW_BAD_BLOCK, 0), 0);
    assert_eq!(ota_ldrw_after_block(0, 0), Loader::Broken as u8);
    assert_eq!(ota_ldrw_after_block(1, 3), Loader::Unproven as u8);
}

#[test]
fn a_record_that_outlived_a_cable_install_is_dropped() {
    // Review point 4: the web flasher keeps NVS, so a record can describe a loader no longer there.
    let img = image(BLOCK * 3, 9);
    let cable = image(BLOCK * 3 + 500, 4);
    let m = manifest(&img, 20);
    let s = stream(&img);
    // a) Written (stage 2), then another loader by cable: the record goes, so offering the
    //    recorded loader again writes it instead of answering "installed".
    let mut nvs = Nvs::new(None);
    let mut f = Flash(vec![0xAA; BLOCK * 4]);
    let mut sess = Session::begin(&m, &mut nvs).unwrap();
    assert_eq!(feed(&mut sess, &s, &mut nvs, &mut f), Ok(true));
    sess.proven(&mut nvs).unwrap();
    assert_eq!(fix(&nvs, &f, None, true), Fix::Keep, "still the recorded loader");
    f.0[..cable.len()].copy_from_slice(&cable);
    assert_eq!(fix(&nvs, &f, None, true), Fix::Forget);
    // b) Stage 1 past block 0, then a complete loader by cable: no longer Broken.
    let mut nvs = Nvs::new(None);
    let mut f = Flash(vec![0xAA; BLOCK * 4]);
    let mut sess = Session::begin(&m, &mut nvs).unwrap();
    sess.block(&s[0].0, &s[0].1, &mut nvs, &mut f).unwrap();
    assert_eq!(fix(&nvs, &f, None, false), Fix::Torn, "half written");
    f.0[..cable.len()].copy_from_slice(&cable);
    assert_eq!(fix(&nvs, &f, None, true), Fix::Forget);
    // c) Every block in, only the last store failed: written, not broken.
    let mut nvs = Nvs::new(Some(3)); // record, block 0, block 1; block 2's store fails
    let mut f = Flash(vec![0xAA; BLOCK * 4]);
    let mut sess = Session::begin(&m, &mut nvs).unwrap();
    assert_eq!(feed(&mut sess, &s, &mut nvs, &mut f), Err(Stop::NoRecord));
    assert_eq!(nvs.get().unwrap().stage, Stage::Writing);
    assert_eq!(fix(&nvs, &f, None, true), Fix::Written);
}

#[test]
fn the_own_loader_written_back_drops_the_record_only_after_a_whole_read_back() {
    // The way back: the lamp's own loader (the one it came with) written over a failed one.
    // Never `Proven` by a write: the record is dropped, and only once the whole partition
    // reads back as the own loader. A cut anywhere before leaves a record that isn't usable.
    let own_img = image(BLOCK * 3 + 100, 1);
    let own = Some((head_of(own_img.len() as u32, |i| block(&own_img, i)), own_img.len() as u32));
    let new_img = image(BLOCK * 4, 9); // covers every sector the own loader uses
    // The new loader is written and fails here.
    let mut nvs = Nvs::new(None);
    let mut f = Flash(own_img.clone());
    f.0.resize(BLOCK * 4, 0xFF);
    let mut sess = Session::begin(&manifest(&new_img, 20), &mut nvs).unwrap();
    assert_eq!(feed(&mut sess, &stream(&new_img), &mut nvs, &mut f), Ok(true));
    assert_eq!(loader_state(nvs.get().as_ref(), true, true), Loader::Failed);
    // The return package: the own loader, cut after every block in turn.
    let m = manifest(&own_img, 1);
    let s = stream(&own_img);
    for cut in 0..s.len() {
        let mut n2 = Nvs { rec: nvs.rec, room: None, puts: 0 };
        let mut f2 = Flash(f.0.clone());
        let mut sess = Session::begin(&m, &mut n2).unwrap();
        for (i, (b, nx)) in s.iter().enumerate().take(cut + 1) {
            let done = sess.block(b, nx, &mut n2, &mut f2).unwrap();
            assert_eq!(done, i + 1 == s.len());
        }
        let rec = n2.get().expect("a record until the read-back");
        let got = fix(&n2, &f2, own, cut + 1 == s.len());
        if cut + 1 < s.len() {
            assert_eq!(rec.stage, Stage::Writing);
            assert_eq!(got, Fix::Torn, "cut after block {cut}: torn, never no record");
            assert_eq!(loader_state(Some(&rec), false, false), Loader::Broken);
        } else {
            // Whole: the store says written (after the read-back in `block`), and the next
            // judge (now, or after a cut before the drop) drops it: the lamp as it came.
            assert_eq!(rec.stage, Stage::Written);
            assert_eq!(got, Fix::Forget);
            assert_eq!(loader_state(None, true, false), Loader::Usable);
        }
        // Damage under a written block before the read-back: never dropped.
        if cut + 1 == s.len() {
            f2.0[10] ^= 1;
            assert_eq!(fix(&n2, &f2, own, false), Fix::Torn);
        }
    }
}

#[test]
fn no_record_is_usable_only_when_the_partition_holds_the_own_loader() {
    let own_img = image(BLOCK * 2 + 9, 1);
    let own = Some((head_of(own_img.len() as u32, |i| block(&own_img, i)), own_img.len() as u32));
    let nvs = Nvs::new(None);
    let mut f = Flash(own_img.clone());
    f.0.resize(BLOCK * 3, 0xFF);
    assert_eq!(fix(&nvs, &f, own, false), Fix::Keep, "the own loader: no image check needed");
    // Something else in its place with no record: a loader by cable (verifies) becomes the
    // lamp's own; anything that doesn't verify is torn.
    f.0[BLOCK + 3] ^= 0x40;
    assert_eq!(fix(&nvs, &f, own, true), Fix::NoteOwn);
    assert_eq!(fix(&nvs, &f, own, false), Fix::Torn);
    // Nothing noted (the lamp as shipped): no record rests on no write having touched it.
    assert_eq!(fix(&nvs, &f, None, false), Fix::Keep);
}

#[test]
fn the_return_package_and_newer_loaders_in_every_state() {
    // Unproven, torn or failed: the lamp's own loader (the return package) is always taken,
    // with no marker, whatever loader failed (only the failed one itself is refused).
    for st in [Loader::Unproven, Loader::Broken, Loader::Failed] {
        assert_eq!(loader_offer(st, false), Ok(()), "{st:?}");
        assert_eq!(first_block(true, false, false), Ok(()), "{st:?}: own, no marker");
        assert!(matches!(may_write_loader(st, 3, true, Link::Wifi, false), Ok(())), "{st:?}");
    }
    assert_eq!(loader_offer(Loader::Failed, true), Err("loader_failed_here"));
    // Proven (usable): a newer signed loader with a marker is still taken; once proven, the
    // new loader is the lamp's own, so the 1.19.5 loader (no marker) is not.
    assert_eq!(loader_offer(Loader::Usable, false), Ok(()));
    assert_eq!(first_block(false, true, false), Ok(()));
    assert_eq!(first_block(false, false, false), Err("no_marker"));
    assert_eq!(ota_ldrw_offer(Loader::Failed as u8, true), 1);
    assert_eq!(ota_ldrw_first_block(false, false), 1);
}

#[test]
fn only_the_proving_visit_proves_a_loader() {
    // No write ends in Proven: every block, a resume, a re-judge, the own loader written back.
    let img = image(BLOCK * 2 + 5, 3);
    let m = manifest(&img, 20);
    let s = stream(&img);
    let mut nvs = Nvs::new(None);
    let mut f = Flash(vec![0xAA; BLOCK * 3]);
    let mut sess = Session::begin(&m, &mut nvs).unwrap();
    for (b, nx) in &s {
        sess.block(b, nx, &mut nvs, &mut f).unwrap();
        assert_ne!(nvs.get().unwrap().stage, Stage::Proven);
    }
    let _ = Session::begin(&m, &mut nvs).unwrap();
    assert_eq!(fix(&nvs, &f, None, true), Fix::Keep);
    assert_eq!(nvs.get().unwrap().stage, Stage::Written);
    assert_eq!(loader_state(nvs.get().as_ref(), true, false), Loader::Unproven);
    // Only `proven` (called when the visit's loader reported back) sets it.
    sess.proven(&mut nvs).unwrap();
    assert_eq!(nvs.get().unwrap().stage, Stage::Proven);
}

// -- the return package (FLAG_PUBLISHED): on a lamp whose own loader is another 1.1x one --

fn signed_flags(img: &[u8], version: u32, flags: u32) -> Manifest {
    Manifest { flags: flags | FLAG_LOADER | FLAG_CHAIN, ..manifest(img, version) }
}

/// A lamp cable-installed with an older published loader (not 1.19.5's), then a new loader
/// written over the air and left `state`. Returns the store, the flash, and the own note.
fn lamp_with_new_loader(state: Loader) -> (Nvs, Flash, Option<([u8; 32], u32)>, Vec<u8>) {
    let old = image(BLOCK * 3 + 40, 11); // e.g. 1.16.0's loader: the lamp's own
    let own = Some((head_of(old.len() as u32, |i| block(&old, i)), old.len() as u32));
    let new = image(BLOCK * 4, 21);
    let mut f = Flash(old.clone());
    f.0.resize(BLOCK * 5, 0xFF);
    let mut nvs = Nvs::new(None);
    let mut sess = Session::begin(&manifest(&new, 1020000), &mut nvs).unwrap();
    let s = stream(&new);
    match state {
        Loader::Broken => {
            sess.block(&s[0].0, &s[0].1, &mut nvs, &mut f).unwrap();
            sess.block(&s[1].0, &s[1].1, &mut nvs, &mut f).unwrap();
        }
        _ => assert_eq!(feed(&mut sess, &s, &mut nvs, &mut f), Ok(true)),
    }
    (nvs, f, own, new)
}

/// What the app judges: the record against the partition, then the state.
fn judge(nvs: &mut Nvs, f: &Flash, own: &mut Option<([u8; 32], u32)>, failed: bool, verifies: bool) -> Loader {
    match fix(nvs, f, *own, verifies) {
        Fix::Forget => nvs.rec = None,
        // The app notes the loader in place as its own (note_own); here: nothing noted.
        Fix::NoteOwn => *own = None,
        _ => {}
    }
    let torn = fix(nvs, f, *own, verifies) == Fix::Torn;
    loader_state(nvs.get().as_ref(), !torn && verifies, failed)
}

#[test]
fn the_return_package_over_another_1_1x_loader_in_every_unproven_state() {
    let ret = image(BLOCK * 3 + 777, 5); // the 1.19.5 loader: not this lamp's own, no marker
    for (st, failed) in [(Loader::Failed, true), (Loader::Broken, false), (Loader::Unproven, false)] {
        let (mut nvs, mut f, mut own, _) = lamp_with_new_loader(st);
        let before = loader_state(nvs.get().as_ref(), st != Loader::Broken, failed);
        assert_eq!(before, st);
        assert_ne!(app_update_way(before), UpdateWay::Go, "{st:?}: no app update yet");
        // Unsigned flag or no flag: refused at block 0, as before.
        assert_eq!(first_block(false, false, published_counts(0, st)), Err("no_marker"), "{st:?}");
        // The return package, signed published: taken without a marker.
        let m = signed_flags(&ret, 1019005, FLAG_PUBLISHED);
        assert!(published_counts(m.flags, st));
        assert_eq!(loader_offer(st, false), Ok(()));
        assert_eq!(first_block(false, false, true), Ok(()), "{st:?}");
        let mut sess = Session::begin_as(&m, true, &mut nvs).unwrap();
        assert_eq!(feed(&mut sess, &stream(&ret), &mut nvs, &mut f), Ok(true));
        assert_eq!(nvs.get().unwrap().stage, Stage::Written);
        // Read back whole: the record goes; the loader in place is noted as the lamp's own.
        assert_eq!(fix(&nvs, &f, own, true), Fix::Forget, "{st:?}");
        nvs.rec = None;
        assert_eq!(fix(&nvs, &f, own, true), Fix::NoteOwn);
        own = Some((m.sha256, m.size));
        assert_eq!(fix(&nvs, &f, own, false), Fix::Keep);
        let now = loader_state(None, true, false);
        assert_eq!(now, Loader::Usable, "{st:?}");
        assert_eq!(app_update_way(now), UpdateWay::Go, "{st:?}: the app update goes");
    }
}

#[test]
fn a_proven_loader_refuses_the_return_package() {
    let ret = image(BLOCK * 2, 5);
    let m = signed_flags(&ret, 1019005, FLAG_PUBLISHED);
    assert!(!published_counts(m.flags, Loader::Usable));
    assert_eq!(first_block(false, false, published_counts(m.flags, Loader::Usable)), Err("no_marker"));
    // Even begun (the begin stores nothing but a record), its record isn't published: a later
    // read-back could never drop it without a visit.
    let mut nvs = Nvs::new(None);
    let s = Session::begin_as(&m, published_counts(m.flags, Loader::Usable), &mut nvs).unwrap();
    assert!(!s.rec.published);
    // And the app update still goes: the begun record at block 0 over the own loader in place.
    let own_img = image(BLOCK * 2 + 3, 8);
    let own = Some((head_of(own_img.len() as u32, |i| block(&own_img, i)), own_img.len() as u32));
    let mut f = Flash(own_img);
    f.0.resize(BLOCK * 3, 0xFF);
    assert_eq!(fix(&nvs, &f, own, false), Fix::Keep);
    assert_eq!(app_update_way(loader_state(nvs.get().as_ref(), true, false)), UpdateWay::Go);
}

#[test]
fn a_power_cut_at_every_step_of_the_return_leaves_it_takeable_again() {
    let ret = image(BLOCK * 3 + 777, 5);
    let m = signed_flags(&ret, 1019005, FLAG_PUBLISHED);
    let s = stream(&ret);
    for cut in 0..=s.len() + 2 {
        let (mut nvs, mut f, mut own, _) = lamp_with_new_loader(Loader::Failed);
        let mut sess = Session::begin_as(&m, true, &mut nvs).unwrap();
        // Cuts: after block `cut` (0..len-1); len: every block in, the Written store lost;
        // len+1: Written stored, not yet dropped; len+2: dropped, own not yet noted.
        if cut < s.len() {
            for (b, nx) in s.iter().take(cut + 1) {
                sess.block(b, nx, &mut nvs, &mut f).unwrap();
            }
        } else {
            if cut == s.len() {
                nvs.room = Some(s.len() as u32 - 1); // the last block's store fails
            }
            let r = feed(&mut sess, &s, &mut nvs, &mut f);
            assert_eq!(r.is_ok(), cut != s.len(), "cut {cut}");
            nvs.room = None;
            if cut == s.len() + 2 {
                nvs.rec = None;
            }
        }
        // The next start judges it.
        let last = cut + 1 >= s.len();
        let st = judge(&mut nvs, &f, &mut own, false, last);
        if !last {
            assert_eq!(st, Loader::Broken, "cut after block {cut}: torn, never no record");
            // Taken again: the same package resumes (published still counts: torn).
            assert!(published_counts(m.flags, st));
            let mut again = Session::begin_as(&m, true, &mut nvs).unwrap();
            assert_eq!(again.rec.chain.next_block, cut as u32 + 1);
            assert_eq!(feed(&mut again, &s, &mut nvs, &mut f), Ok(true));
        }
        let st = judge(&mut nvs, &f, &mut own, false, true);
        assert_eq!(st, Loader::Usable, "cut {cut}: in place at the end");
        assert!(nvs.get().is_none(), "cut {cut}: no record once read back whole");
        assert_eq!(app_update_way(st), UpdateWay::Go, "cut {cut}: the app update goes");
    }
}

#[test]
fn a_failed_loader_is_refused_alone_then_taken_again_after_the_return() {
    let (mut nvs, mut f, mut own, new) = lamp_with_new_loader(Loader::Failed);
    let new_m = manifest(&new, 1020000);
    let same = nvs.get().unwrap().head == new_m.sha256;
    assert!(same);
    // The identical bytes started here and gave up: refused (the way out: the return package).
    assert_eq!(loader_offer(Loader::Failed, same), Err("loader_failed_here"));
    // Never started again by itself.
    for m in [
        Moment { dark: true, ..Default::default() },
        Moment { in_use: true, since_chance_ms: OVERDUE_MS * 10, ..Default::default() },
    ] {
        assert_eq!(probe_now(Loader::Failed, &m, true), None);
    }
    // The return package goes in.
    let ret = image(BLOCK * 3 + 777, 5);
    let rm = signed_flags(&ret, 1019005, FLAG_PUBLISHED);
    let mut sess = Session::begin_as(&rm, true, &mut nvs).unwrap();
    assert_eq!(feed(&mut sess, &stream(&ret), &mut nvs, &mut f), Ok(true));
    assert_eq!(judge(&mut nvs, &f, &mut own, false, true), Loader::Usable);
    // The user offers the same new loader again: taken (a one-off fault isn't permanent).
    let same = nvs.get().is_some_and(|r| r.head == new_m.sha256);
    assert!(!same);
    assert_eq!(loader_offer(Loader::Usable, same), Ok(()));
    let mut sess = Session::begin(&new_m, &mut nvs).unwrap();
    assert_eq!(sess.rec.chain.next_block, 0, "a new write from block 0");
    assert_eq!(feed(&mut sess, &stream(&new), &mut nvs, &mut f), Ok(true));
    assert_eq!(judge(&mut nvs, &f, &mut own, false, true), Loader::Unproven, "and visited again, as any new loader");
}

#[test]
fn the_published_flag_survives_its_stored_form() {
    let img = image(BLOCK * 2, 4);
    let m = signed_flags(&img, 1019005, FLAG_PUBLISHED);
    let mut nvs = Nvs::new(None);
    let s = Session::begin_as(&m, true, &mut nvs).unwrap();
    let back = Record::decode(&s.rec.encode()).unwrap();
    assert!(back.published);
    assert_eq!(back.stage, Stage::Writing);
    // The same loader begun the other way starts a new record.
    let t = Session::begin_as(&m, false, &mut nvs).unwrap();
    assert!(!t.rec.published);
}

#[test]
fn an_offer_refused_at_block_0_never_turns_a_failed_loader_usable() {
    // The begin stores its record before block 0; refused there (no_marker), the record no
    // longer says "failed". The written loader in place isn't the lamp's own: half written.
    for st in [Loader::Failed, Loader::Unproven] {
        let (mut nvs, f, own, _) = lamp_with_new_loader(st);
        let plain = signed_flags(&image(BLOCK * 3 + 777, 5), 1019005, 0);
        assert!(!published_counts(plain.flags, st));
        let _ = Session::begin_as(&plain, false, &mut nvs).unwrap();
        assert_eq!(first_block(false, false, false), Err("no_marker"));
        assert_eq!(nvs.get().unwrap().chain.next_block, 0);
        assert_eq!(fix(&nvs, &f, own, true), Fix::Torn, "{st:?}");
        let now = loader_state(nvs.get().as_ref(), false, false);
        assert_eq!(now, Loader::Broken, "{st:?}: never handed over to");
        assert_eq!(probe_now(now, &Moment { dark: true, ..Default::default() }, true), None);
        // The return package is still taken (published counts over a half-written loader).
        assert!(published_counts(FLAG_PUBLISHED, now));
    }
}

#[test]
fn new_wifi_while_half_written_finishes_over_bluetooth_or_the_new_wifi() {
    // The forget-Wi-Fi wait is not wired at this version (no lamp command forgets Wi-Fi; Wi-Fi
    // details change by setting up again over Bluetooth). The way back without a cable: a
    // half-written loader may be finished over Bluetooth, even on 4 MB, or over the new Wi-Fi,
    // and the record survives a power cut on the way.
    let img = image(BLOCK * 5, 3);
    let m = manifest(&img, 20);
    let s = stream(&img);
    let mut nvs = Nvs::new(None);
    let mut f = Flash(vec![0xAA; BLOCK * 6]);
    let mut sess = Session::begin(&m, &mut nvs).unwrap();
    for (b, nx) in s.iter().take(2) {
        sess.block(b, nx, &mut nvs, &mut f).unwrap();
    }
    let st = loader_state(nvs.get().as_ref(), false, false);
    assert_eq!(st, Loader::Broken);
    assert!(forget_wifi_waits(st), "the rule the app would follow, once wired");
    // No Wi-Fi now (forgotten, or set up for a network out of reach), and no good starts
    // counted yet after the change: Bluetooth may finish it, on any flash size.
    for big in [false, true] {
        assert!(matches!(may_write_loader(st, 0, false, Link::Bluetooth, big), Ok(())));
    }
    // Power cut: the next start resumes the same package from the record, over either link.
    let kept = nvs.get().unwrap();
    assert_eq!(kept.chain.next_block, 2);
    assert!(matches!(may_write_loader(st, 0, false, Link::Wifi, false), Ok(())));
    let mut again = Session::begin(&m, &mut nvs).unwrap();
    assert_eq!(again.rec.chain.next_block, 2);
    assert_eq!(feed(&mut again, &s, &mut nvs, &mut f), Ok(true));
    let st = loader_state(nvs.get().as_ref(), true, false);
    assert_eq!(st, Loader::Unproven);
    assert!(!forget_wifi_waits(st));
}

// -- the whole check right before an app update hands over; none at a plain start ---------

/// The app's check before a hand-over: reconcile until settled, then the state.
fn before_handover(nvs: &mut Nvs, f: &Flash, own: &mut Option<([u8; 32], u32)>, verifies: bool) -> Result<(), &'static str> {
    before_handover_f(nvs, f, own, verifies, false)
}

fn before_handover_f(
    nvs: &mut Nvs,
    f: &Flash,
    own: &mut Option<([u8; 32], u32)>,
    verifies: bool,
    failed: bool,
) -> Result<(), &'static str> {
    let mut first = Fix::Keep;
    let mut torn = false;
    for _ in 0..3 {
        let x = fix(nvs, f, *own, verifies);
        if first == Fix::Keep {
            first = x;
        }
        match x {
            Fix::Keep => break,
            Fix::Forget => nvs.rec = None,
            Fix::Written => {}
            Fix::NoteOwn => {
                // note_own: the loader in place is the lamp's own from now on
                let size = own.map(|o| o.1).unwrap_or(BLOCK as u32);
                *own = Some((head(f, size), size));
                break;
            }
            Fix::Torn => {
                torn = true;
                break;
            }
        }
    }
    handover_check(first)?;
    match app_update_way(loader_state(nvs.get().as_ref(), !torn, failed)) {
        UpdateWay::Go => Ok(()),
        UpdateWay::ProveFirst => Err("proving_loader"),
        UpdateWay::WriteLoader => Err("loader_unproven"),
    }
}

/// A lamp with `new` written over the air and proven (record Proven, own = new).
fn proven_lamp(new: &[u8]) -> (Nvs, Flash, Option<([u8; 32], u32)>) {
    let mut nvs = Nvs::new(None);
    let mut f = Flash(image(BLOCK * 3 + 9, 1));
    f.0.resize(BLOCK * 6, 0xFF);
    let mut sess = Session::begin(&manifest(new, 1020000), &mut nvs).unwrap();
    assert_eq!(feed(&mut sess, &stream(new), &mut nvs, &mut f), Ok(true));
    sess.proven(&mut nvs).unwrap();
    let own = Some((head_of(new.len() as u32, |i| block(new, i)), new.len() as u32));
    (nvs, f, own)
}

#[test]
fn a_lamp_reinstalled_by_cable_after_an_air_write_carries_on() {
    let new = image(BLOCK * 4, 21);
    // Unchanged: the update goes.
    let (mut nvs, f, mut own) = proven_lamp(&new);
    assert_eq!(before_handover(&mut nvs, &f, &mut own, true), Ok(()));
    assert_eq!(nvs.get().unwrap().stage, Stage::Proven);
    // Proven record, another loader put on by cable that verifies: the record goes, the lamp
    // is one that never had a loader written over the air, and the update goes on at once.
    let (mut nvs, mut f, mut own) = proven_lamp(&new);
    f.0[..BLOCK * 3].copy_from_slice(&image(BLOCK * 3, 55));
    assert_eq!(before_handover(&mut nvs, &f, &mut own, true), Ok(()));
    assert!(nvs.get().is_none(), "the old record is dropped");
    // Proven record, a changed loader that doesn't verify: refused, the app keeps running.
    let (mut nvs, mut f, mut own) = proven_lamp(&new);
    f.0[100] ^= 0x10;
    assert_eq!(before_handover(&mut nvs, &f, &mut own, false), Err("loader_unproven"));
    // No record, a foreign verifying loader by cable: goes on; a damaged one: refused.
    let own_img = image(BLOCK * 3 + 9, 1);
    let own_head = head_of(own_img.len() as u32, |i| block(&own_img, i));
    let mut f = Flash(image(BLOCK * 4, 77));
    f.0.resize(BLOCK * 6, 0xFF);
    let mut own = Some((own_head, own_img.len() as u32));
    assert_eq!(before_handover(&mut Nvs::new(None), &f, &mut own, true), Ok(()));
    let mut f = Flash(own_img.clone());
    f.0[100] ^= 0x10;
    let mut own = Some((own_head, own_img.len() as u32));
    assert_eq!(before_handover(&mut Nvs::new(None), &f, &mut own, false), Err("loader_unproven"));
}

#[test]
fn unproven_torn_and_failed_records_are_never_made_trusted_at_the_hand_over() {
    let old = image(BLOCK * 3 + 9, 1);
    let new = image(BLOCK * 4, 21);
    let own = Some((head_of(old.len() as u32, |i| block(&old, i)), old.len() as u32));
    // Unproven: written whole, not started here yet: the update proves it first.
    let mut nvs = Nvs::new(None);
    let mut f = Flash(old.clone());
    f.0.resize(BLOCK * 6, 0xFF);
    let mut sess = Session::begin(&manifest(&new, 1020000), &mut nvs).unwrap();
    assert_eq!(feed(&mut sess, &stream(&new), &mut nvs, &mut f), Ok(true));
    assert_eq!(before_handover(&mut nvs, &f, &mut own.clone(), true), Err("proving_loader"));
    // Failed: the same, after it gave up here: a loader has to be written.
    assert_eq!(before_handover_f(&mut nvs, &f, &mut own.clone(), true, true), Err("loader_unproven"));
    // Torn: cut half way: no hand-over.
    let mut nvs = Nvs::new(None);
    let mut f = Flash(old.clone());
    f.0.resize(BLOCK * 6, 0xFF);
    let mut sess = Session::begin(&manifest(&new, 1020000), &mut nvs).unwrap();
    let s = stream(&new);
    for k in 0..2 {
        assert_eq!(sess.block(&s[k].0, &s[k].1, &mut nvs, &mut f), Ok(false));
    }
    assert_eq!(before_handover(&mut nvs, &f, &mut own.clone(), false), Err("loader_unproven"));
}

#[test]
fn a_power_cut_between_dropping_the_record_and_the_hand_over_carries_on_after_it() {
    let new = image(BLOCK * 4, 21);
    let (mut nvs, mut f, own) = proven_lamp(&new);
    f.0[..BLOCK * 3].copy_from_slice(&image(BLOCK * 3, 55));
    // The check drops the record, then the power goes before the hand-over (or the own note).
    assert_eq!(fix(&nvs, &f, own, true), Fix::Forget);
    nvs.rec = None;
    // The next start: no record, the old own note: the next offer notes the cable loader
    // as the lamp's own and goes on, as for a lamp that never had one written.
    assert!(!start_reads_head(nvs.get().as_ref()));
    let mut own = own;
    assert_eq!(before_handover(&mut nvs, &f, &mut own, true), Ok(()));
    assert_eq!(own.map(|o| o.0), Some(head(&f, own.unwrap().1)));
    assert_eq!(before_handover(&mut nvs, &f, &mut own, true), Ok(()), "and settled");
}

#[test]
fn a_plain_start_reads_no_head() {
    let img = image(BLOCK * 2, 3);
    let m = manifest(&img, 20);
    let s = stream(&img);
    let mut nvs = Nvs::new(None);
    let mut f = Flash(vec![0xAA; BLOCK * 3]);
    assert!(!start_reads_head(None), "no record");
    let mut sess = Session::begin(&m, &mut nvs).unwrap();
    assert!(start_reads_head(nvs.get().as_ref()), "Writing");
    assert_eq!(feed(&mut sess, &s, &mut nvs, &mut f), Ok(true));
    assert!(start_reads_head(nvs.get().as_ref()), "Written: the start after a write");
    sess.proven(&mut nvs).unwrap();
    assert!(!start_reads_head(nvs.get().as_ref()), "Proven: a normal restart reads nothing");
}

// -- the head read a block at a time (a loop pass each), never a second at once ----------

#[test]
fn a_head_walked_a_block_at_a_time_is_the_whole_read() {
    for size in [1u32, BLOCK as u32, BLOCK as u32 * 3 + 7, BLOCK as u32 * 9] {
        let img = image(size as usize, 5);
        let whole = head_of_by(size, |i, h| h.update(block(&img, i)));
        for step in [1u32, 2, 4] {
            let mut w = HeadWalk::new(size);
            let mut calls = 0;
            let got = loop {
                calls += 1;
                if let Some(h) = w.step(step, |i, h| h.update(block(&img, i))) {
                    break h;
                }
                assert!(calls < 100);
            };
            assert_eq!(got, whole, "size {size} step {step}");
            assert_eq!(calls, blocks(size).div_ceil(step).max(1));
        }
    }
}
