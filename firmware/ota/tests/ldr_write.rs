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
