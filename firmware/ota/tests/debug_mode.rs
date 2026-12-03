//! Debug mode (docs/design/ota.md "Debug mode"), with real P-256 signatures through the
//! C ABI the C6 loader and the P4 app call (`ota_key_verify`, `ota_floor_after_ring`,
//! `ota_epoch_apply_verified`):
//!
//! - a manifest signed by the PUBLIC debug (test) key is refused with the flag off and
//!   accepted with it on, and installing it raises no security floor;
//! - a key-epoch record signed by a debug key is refused even with the flag on, and the key
//!   state is untouched;
//! - the release path is unchanged, flag on or off (same verdicts, same floor);
//! - the debug ring holds no release key (key-id overlap is by design; key values never).

use std::ffi::{c_void, CStr};
use std::path::PathBuf;

use p256::ecdsa::signature::{Signer, Verifier};
use p256::ecdsa::{Signature, SigningKey, VerifyingKey};

use splanc_ota::capi::{ota_epoch_apply_verified, ota_floor_after_ring, ota_key_verify, OtaKeyStateC};
use splanc_ota::keyring::{self, EpochRecord, KeyRefusal, KeyState, Ring};
use splanc_ota::manifest::Manifest;

fn runfile(var: &str) -> PathBuf {
    let rel = std::env::var(var).unwrap_or_else(|_| panic!("{var} unset"));
    let base = std::env::var("RUNFILES_DIR")
        .or_else(|_| std::env::var("TEST_SRCDIR"))
        .map(PathBuf::from)
        .unwrap_or_default();
    for cand in [base.join("_main").join(&rel), PathBuf::from(&rel)] {
        if cand.exists() {
            return cand;
        }
    }
    panic!("runfile {rel} not found");
}

fn hex_file(var: &str) -> Option<Vec<u8>> {
    let text: String = std::fs::read_to_string(runfile(var))
        .unwrap()
        .lines()
        .filter(|l| !l.trim().starts_with('#'))
        .collect::<String>()
        .trim()
        .to_string();
    if text == "UNSET" {
        return None;
    }
    Some((0..text.len()).step_by(2).map(|i| u8::from_str_radix(&text[i..i + 2], 16).unwrap()).collect())
}

fn key(var: &str) -> SigningKey {
    SigningKey::from_slice(&hex_file(var).unwrap()).unwrap()
}

fn sec1(k: &SigningKey) -> [u8; 65] {
    VerifyingKey::from(k).to_encoded_point(false).as_bytes().try_into().unwrap()
}

/// The rings a verifier holds: id -> SEC1 public key.
struct Rings {
    release: Vec<(u8, [u8; 65])>,
    debug: Vec<(u8, [u8; 65])>,
    calls: Vec<(u8, u8)>,
}

impl Rings {
    fn mask(r: &[(u8, [u8; 65])]) -> u32 {
        r.iter().fold(0, |m, (id, _)| m | 1 << id)
    }
}

unsafe extern "C" fn verify_cb(ctx: *mut c_void, ring: u8, id: u8, signed: *const u8, sig: *const u8) -> bool {
    let rings = &mut *(ctx as *mut Rings);
    rings.calls.push((ring, id));
    let set = match ring {
        1 => &rings.release,
        2 => &rings.debug,
        _ => return false,
    };
    let Some((_, pk)) = set.iter().find(|(i, _)| *i == id) else { return false };
    // The manifest signs 44 bytes; a key epoch 16 (the callback's caller knows which).
    let len = if EPOCH.with(|e| *e.borrow()) { 16 } else { 44 };
    let msg = std::slice::from_raw_parts(signed, len);
    let sig = Signature::from_slice(std::slice::from_raw_parts(sig, 64)).unwrap();
    VerifyingKey::from_sec1_bytes(pk).unwrap().verify(msg, &sig).is_ok()
}

thread_local! {
    static EPOCH: std::cell::RefCell<bool> = const { std::cell::RefCell::new(false) };
}

/// The stand-in release key (the real one's private half is a CI secret): any key that
/// isn't a test key. The test keys are the debug ring, as in a release build (ring.bzl).
fn setup() -> (Rings, SigningKey, SigningKey, SigningKey) {
    let release = SigningKey::from_slice(&[0x42; 32]).unwrap();
    let test = key("OTA_TEST_KEY");
    let test_backup = key("OTA_TEST_BACKUP_KEY");
    let rings = Rings {
        release: vec![(0, sec1(&release))],
        debug: vec![(0, sec1(&test)), (1, sec1(&test_backup))],
        calls: vec![],
    };
    (rings, release, test, test_backup)
}

fn manifest(k: &SigningKey, key_id: u8, security_version: u8) -> [u8; 108] {
    let mut m = Manifest::unsigned(1_009_000, 4096, [7; 32], keyring::flags(key_id, security_version));
    let sig: Signature = k.sign(&m.signed_bytes());
    m.signature.copy_from_slice(&sig.to_bytes());
    m.encode()
}

fn epoch(k: &SigningKey, signer: u8, epoch: u32, revoked: u32) -> [u8; 80] {
    let mut r = EpochRecord { epoch, revoked, signer, signature: [0; 64] };
    let sig: Signature = k.sign(&r.signed_bytes());
    r.signature.copy_from_slice(&sig.to_bytes());
    r.encode()
}

/// `ota_key_verify` as the loader calls it: Ok(ring) or Err(code).
fn verify(rings: &mut Rings, m: &[u8; 108], debug_on: bool, st: &OtaKeyStateC) -> Result<u8, String> {
    EPOCH.with(|e| *e.borrow_mut() = false);
    let (rm, dm) = (Rings::mask(&rings.release), Rings::mask(&rings.debug));
    let mut ring = 99u8;
    let err = unsafe {
        ota_key_verify(m.as_ptr(), m.len(), rm, dm, debug_on, st, Some(verify_cb), rings as *mut Rings as *mut c_void, &mut ring)
    };
    if err.is_null() {
        Ok(ring)
    } else {
        assert_eq!(ring, 0);
        Err(unsafe { CStr::from_ptr(err) }.to_str().unwrap().to_string())
    }
}

fn state(floor: u8) -> OtaKeyStateC {
    OtaKeyStateC { epoch: 3, revoked: 0, security_floor: floor }
}

#[test]
fn debug_signed_manifest_refused_with_the_flag_off() {
    let (mut rings, _, test, test_backup) = setup();
    let st = state(0);
    // What the device answered before debug mode existed: the release key 0 doesn't verify
    // a test-key signature (bad_signature); there is no release key 1 (unknown_key).
    assert_eq!(verify(&mut rings, &manifest(&test, 0, 0), false, &st), Err("bad_signature".into()));
    assert_eq!(verify(&mut rings, &manifest(&test_backup, 1, 0), false, &st), Err("unknown_key".into()));
    // The flag off never even asks the debug ring.
    assert!(rings.calls.iter().all(|(ring, _)| *ring == 1), "{:?}", rings.calls);
}

#[test]
fn debug_signed_manifest_accepted_with_the_flag_on_and_moves_no_key_state() {
    let (mut rings, _, test, test_backup) = setup();
    let st = state(2);
    let m = manifest(&test, 0, 5);
    assert_eq!(verify(&mut rings, &m, true, &st), Ok(Ring::Debug.code()));
    assert_eq!(verify(&mut rings, &manifest(&test_backup, 1, 2), true, &st), Ok(Ring::Debug.code()));
    // Installing a debug image keeps the floor where it was (it would be 5 for a release one).
    assert_eq!(unsafe { ota_floor_after_ring(&st, m.as_ptr(), m.len(), Ring::Debug.code()) }, 2);
    assert_eq!(unsafe { ota_floor_after_ring(&st, m.as_ptr(), m.len(), Ring::Release.code()) }, 5);
    // The floor still applies to debug images (below it: refused, flag or not).
    assert_eq!(verify(&mut rings, &manifest(&test, 0, 1), true, &st), Err("security_floor".into()));
    // A tampered debug-signed manifest is still refused.
    let mut bad = m;
    bad[0] ^= 1;
    assert_eq!(verify(&mut rings, &bad, true, &st), Err("bad_signature".into()));
    // A key id outside both rings: unknown, as before.
    assert_eq!(verify(&mut rings, &manifest(&test, 2, 5), true, &st), Err("unknown_key".into()));
}

#[test]
fn release_path_unchanged_flag_on_or_off() {
    let (mut rings, release, test, _) = setup();
    for debug_on in [false, true] {
        let st = state(1);
        assert_eq!(verify(&mut rings, &manifest(&release, 0, 1), debug_on, &st), Ok(Ring::Release.code()));
        assert_eq!(verify(&mut rings, &manifest(&release, 0, 0), debug_on, &st), Err("security_floor".into()));
        // Revoked release key: refused (the debug key 0 doesn't verify a release signature).
        let revoked = OtaKeyStateC { revoked: 1, ..state(0) };
        assert_eq!(verify(&mut rings, &manifest(&release, 0, 1), debug_on, &revoked), Err("revoked_key".into()));
        // The release key is tried first: a release-signed manifest never reaches the debug ring.
        rings.calls.clear();
        verify(&mut rings, &manifest(&release, 0, 3), debug_on, &st).unwrap();
        assert_eq!(rings.calls, vec![(1, 0)]);
    }
    // Pure core too: the flag off is exactly select_key + the release key's check.
    let m = Manifest::decode(&manifest(&test, 0, 0)).unwrap();
    let st = KeyState::default();
    let r = keyring::verify_manifest(&m, |id| id == 0, |_| true, false, &st, |ring, _| ring == Ring::Debug);
    assert_eq!(r, Err(KeyRefusal::BadSignature));
}

#[test]
fn debug_signed_key_epoch_refused_even_with_the_flag_on() {
    let (mut rings, release, test, test_backup) = setup();
    let st = state(4);
    let rm = Rings::mask(&rings.release);
    let apply = |rings: &mut Rings, rec: &[u8; 80]| {
        EPOCH.with(|e| *e.borrow_mut() = true);
        let mut out = OtaKeyStateC { epoch: 0, revoked: 0, security_floor: 0 };
        let err = unsafe {
            ota_epoch_apply_verified(&st, rec.as_ptr(), rec.len(), rm, Some(verify_cb), rings as *mut Rings as *mut c_void, &mut out)
        };
        let r = if err.is_null() { Ok((out.epoch, out.revoked, out.security_floor)) } else { Err(unsafe { CStr::from_ptr(err) }.to_str().unwrap().to_string()) };
        EPOCH.with(|e| *e.borrow_mut() = false);
        r
    };
    // Signed by the debug key 0 (same id as the release key): a bad signature.
    rings.calls.clear();
    assert_eq!(apply(&mut rings, &epoch(&test, 0, 9, 0)), Err("bad_signature".into()));
    // Only ever checked against the release ring: the debug ring is never asked.
    assert!(rings.calls.iter().all(|(ring, _)| *ring == 1), "{:?}", rings.calls);
    // Signed by the debug backup key 1 (no release key 1): unknown.
    assert_eq!(apply(&mut rings, &epoch(&test_backup, 1, 9, 1)), Err("unknown_key".into()));
    // The real release key still moves the epoch (the floor is kept).
    assert_eq!(apply(&mut rings, &epoch(&release, 0, 9, 0)), Ok((9, 0, 4)));
}

#[test]
fn the_debug_ring_holds_no_release_key() {
    // The keys a release build carries (ring.bzl RELEASE_RING) and the debug ring (TEST_RING).
    let release: Vec<(u8, Option<[u8; 65]>)> = ["OTA_RELEASE_PUB", "OTA_BACKUP_PUB", "OTA_NEXT_PUB"]
        .iter()
        .enumerate()
        .map(|(i, v)| (i as u8, hex_file(v).map(|k| k.try_into().unwrap())))
        .collect();
    let debug: Vec<(u8, Option<[u8; 65]>)> = ["OTA_TEST_PUB", "OTA_TEST_BACKUP_PUB"]
        .iter()
        .enumerate()
        .map(|(i, v)| (i as u8, hex_file(v).map(|k| k.try_into().unwrap())))
        .collect();
    assert!(release[0].1.is_some(), "release.pub is provisioned");
    assert_eq!(keyring::ring_collisions(&release, &debug), 0);
    // And the check itself catches one.
    let leaked = vec![(0u8, debug[0].1)];
    assert_eq!(keyring::ring_collisions(&leaked, &debug), 1);
    // The test key files are what the debug ring holds.
    assert_eq!(debug[0].1.unwrap(), sec1(&key("OTA_TEST_KEY")));
}
