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
        assert!(!ldr_ok(Some(&kept), false));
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
fn written_is_not_proven_and_only_proven_is_ldr_ok() {
    let img = image(BLOCK * 2, 7);
    let m = manifest(&img, 20);
    let s = stream(&img);
    let mut nvs = Nvs::new(None);
    let mut f = Flash(vec![0xAA; BLOCK * 2]);
    assert!(ldr_ok(None, true), "the loader the lamp came with");
    let mut sess = Session::begin(&m, &mut nvs).unwrap();
    assert_eq!(sess.proven(&mut nvs), Err(Stop::Refused(Refused::NotALoader)));
    assert_eq!(feed(&mut sess, &s, &mut nvs, &mut f), Ok(true));
    let r = nvs.get().unwrap();
    assert_eq!(r.stage, Stage::Written);
    assert!(!ldr_ok(Some(&r), true), "verifies, not yet started here");
    // A resume of a written loader writes nothing more.
    let mut again = Session::begin(&m, &mut nvs).unwrap();
    assert_eq!(again.block(&s[0].0, &s[0].1, &mut nvs, &mut f), Err(Stop::Refused(Refused::Done)));
    sess.proven(&mut nvs).unwrap();
    assert!(ldr_ok(nvs.get().as_ref(), true));
    assert!(!ldr_ok(nvs.get().as_ref(), false));
}

#[test]
fn a_broken_factory_may_be_finished_over_bluetooth_but_never_started() {
    let img = image(BLOCK * 2, 3);
    let m = manifest(&img, 20);
    let mut nvs = Nvs::new(None);
    let sess = Session::begin(&m, &mut nvs).unwrap();
    // 4 MB: starting over Bluetooth stays forbidden.
    assert_eq!(may_write(3, true, Link::Bluetooth, false), Err(Wait::WifiOnly));
    // A write under way with the factory partition torn: finish it any way.
    assert!(may_resume(Some(&sess.rec), false, Link::Bluetooth, false));
    // The old loader still verifies (the record exists but nothing torn yet): Wi-Fi only.
    assert!(!may_resume(Some(&sess.rec), true, Link::Bluetooth, false));
    assert!(may_resume(Some(&sess.rec), true, Link::Wifi, false));
    assert!(!may_resume(None, true, Link::Bluetooth, false));
    assert!(may_resume(None, true, Link::Bluetooth, true));
}

#[test]
fn forgetting_wifi_waits_only_while_the_factory_partition_does_not_verify() {
    assert!(forget_wifi_waits(false));
    assert!(!forget_wifi_waits(true), "written or proven, or no write: at once");
}

#[test]
fn the_proving_visit_only_for_a_written_loader_and_an_unused_lamp() {
    let img = image(BLOCK, 5);
    let m = manifest(&img, 20);
    let s = stream(&img);
    let mut nvs = Nvs::new(None);
    let mut f = Flash(vec![0xAA; BLOCK]);
    let mut sess = Session::begin(&m, &mut nvs).unwrap();
    assert!(!may_probe(Some(&sess.rec), false, false), "still writing");
    feed(&mut sess, &s, &mut nvs, &mut f).unwrap();
    assert!(may_probe(Some(&sess.rec), false, false));
    assert!(!may_probe(Some(&sess.rec), true, false), "an app is connected");
    assert!(!may_probe(Some(&sess.rec), false, true), "a show time or cue is pending");
    sess.proven(&mut nvs).unwrap();
    assert!(!may_probe(Some(&sess.rec), false, false), "proven already");
    assert!(!may_probe(None, false, false));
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
