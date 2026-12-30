//! WPA3 for the station (feature `wpa3`): the C side of //firmware/sae's join sequence, and
//! the link the data path uses when it is up.
//!
//! One [`Join`] at most, in memory the caller owns (it is only needed while joining and on a
//! WPA3 link, and static RAM is short).

use ledmapper_sae::join::{Do, Join, Platform, Target};
use ledmapper_sae::link::{Act, Link, Step, MGMT_MAX, REPLY_MAX};
use ledmapper_sae::p256::{Limbs, Point};
use ledmapper_sae::rsn::STA_ELEMENTS_MAX;
use ledmapper_sae::{Mac, Prims, AUTH_BODY_MAX};

static mut JOIN: *mut Join = core::ptr::null_mut();

#[repr(C)]
struct Part {
    p: *const u8,
    n: u32,
}

/// The most pieces one digest is made of.
const PARTS: usize = 8;

extern "C" {
    /// SHA-256 over `n` pieces.
    fn ns_wpa3_sha256(parts: *const Part, n: u32, out: *mut u8);
    /// `k * p` on P-256, little-endian; 0 if it worked and isn't the point at infinity.
    fn ns_wpa3_ecc_mul(k: *const u32, px: *const u32, py: *const u32, ox: *mut u32, oy: *mut u32) -> i32;
    fn ns_wpa3_random(out: *mut u8, n: u32);
}

struct Chip;

impl Prims for Chip {
    fn sha256(parts: &[&[u8]]) -> [u8; 32] {
        let mut a = [const { Part { p: core::ptr::null(), n: 0 } }; PARTS];
        for (a, p) in a.iter_mut().zip(parts) {
            *a = Part { p: p.as_ptr(), n: p.len() as u32 };
        }
        let mut o = [0; 32];
        unsafe { ns_wpa3_sha256(a.as_ptr(), parts.len().min(PARTS) as u32, o.as_mut_ptr()) };
        o
    }

    fn mul(k: &Limbs, p: &Point) -> Option<Point> {
        let mut o = *p;
        let r = unsafe { ns_wpa3_ecc_mul(k.as_ptr(), p.x.as_ptr(), p.y.as_ptr(), o.x.as_mut_ptr(), o.y.as_mut_ptr()) };
        (r == 0).then_some(o)
    }
}

impl Platform for Chip {
    fn random(out: &mut [u8]) {
        unsafe { ns_wpa3_random(out.as_mut_ptr(), out.len() as u32) }
    }
}

unsafe fn join() -> Option<&'static mut Join> {
    JOIN.as_mut()
}

/// The WPA3 link, if one is up: then the data path is its.
pub unsafe fn link() -> Option<&'static mut Link> {
    join()?.link().filter(|l| l.is_up())
}

unsafe fn mac(p: *const u8) -> Mac {
    *(p as *const Mac)
}

/// Bytes [`ns_wpa3_target`] needs, 8-byte aligned.
#[no_mangle]
pub extern "C" fn ns_wpa3_size() -> u32 {
    core::mem::size_of::<Join>() as u32
}

/// Whom to join. The first call after [`ns_wpa3_end`] takes `mem`; later ones start over if
/// anything changed, and do nothing otherwise.
#[no_mangle]
pub unsafe extern "C" fn ns_wpa3_target(mem: *mut u8, ap: *const u8, own: *const u8, ssid: *const u8, ssid_len: u32,
                                        pass: *const u8, pass_len: u32) {
    let t = Target::new(
        mac(ap),
        mac(own),
        core::slice::from_raw_parts(ssid, ssid_len as usize),
        core::slice::from_raw_parts(pass, pass_len as usize),
    );
    match join() {
        Some(j) => j.retarget(&t),
        None => {
            let j = mem as *mut Join;
            j.write(Join::new(t));
            JOIN = j;
        }
    }
}

/// Forget it all; returns the memory, wiped, for the caller to free (null if there was none).
#[no_mangle]
pub unsafe extern "C" fn ns_wpa3_end() -> *mut u8 {
    let j = JOIN as *mut u8;
    JOIN = core::ptr::null_mut();
    if !j.is_null() {
        for i in 0..core::mem::size_of::<Join>() {
            j.add(i).write_volatile(0);
        }
    }
    j
}

/// The elements of a beacon or probe response from the AP.
#[no_mangle]
pub unsafe extern "C" fn ns_wpa3_beacon(ies: *const u8, len: u32) {
    if let Some(j) = join() {
        j.on_beacon::<Chip>(core::slice::from_raw_parts(ies, len as usize));
    }
}

fn code(d: Do) -> u32 {
    match d {
        Do::Wait => 0,
        Do::Psk => 1,
        Do::Associate => 2,
        Do::Auth(n) => 1 << 16 | n as u32,
    }
}

/// Not associated: what now? 0 = wait, 1 = go the WPA2 way, 2 = associate, 0x10000 | n = send
/// an Authentication frame whose body is the n bytes in `out` ([`AUTH_BODY_MAX`]).
#[no_mangle]
pub unsafe extern "C" fn ns_wpa3_poll(now_ms: u32, out: *mut u8) -> u32 {
    join().map_or(1, |j| code(j.poll::<Chip>(now_ms, &mut *(out as *mut [u8; AUTH_BODY_MAX]))))
}

/// An Authentication frame's body from the AP. As [`ns_wpa3_poll`]; 1 = this try failed.
#[no_mangle]
pub unsafe extern "C" fn ns_wpa3_on_auth(now_ms: u32, body: *const u8, len: u32, out: *mut u8) -> u32 {
    let b = core::slice::from_raw_parts(body, len as usize);
    join().map_or(0, |j| code(j.on_auth::<Chip>(now_ms, b, &mut *(out as *mut [u8; AUTH_BODY_MAX]))))
}

/// Whether there is a state (else [`ns_wpa3_target`] needs memory).
#[no_mangle]
pub unsafe extern "C" fn ns_wpa3_have() -> u32 {
    join().is_some() as u32
}

/// Whether the next [`ns_wpa3_poll`] goes on deriving the password element.
#[no_mangle]
pub unsafe extern "C" fn ns_wpa3_deriving() -> u32 {
    join().is_some_and(|j| j.deriving()) as u32
}

/// 0 = WPA2 or nothing, 1 = authenticating, 2 = associating or in the handshake, 3 = link up,
/// 4 = link up with protected management frames.
#[no_mangle]
pub unsafe extern "C" fn ns_wpa3_mode() -> u32 {
    let Some(j) = join() else { return 0 };
    if j.authenticating() {
        return 1;
    }
    match j.link() {
        None => 0,
        Some(l) if l.protects_mgmt() => 4,
        Some(l) if l.is_up() => 3,
        Some(_) => 2,
    }
}

#[no_mangle]
pub unsafe extern "C" fn ns_wpa3_ended(now_ms: u32) {
    if let Some(j) = join() {
        j.ended(now_ms);
    }
}

#[no_mangle]
pub unsafe extern "C" fn ns_wpa3_leased() {
    if let Some(j) = join() {
        j.leased();
    }
}

/// The security elements for the Association Request (at most 31 bytes).
#[no_mangle]
pub unsafe extern "C" fn ns_wpa3_elements(out: *mut u8) -> u32 {
    join().map_or(0, |j| j.elements(&mut *(out as *mut [u8; STA_ELEMENTS_MAX])).0 as u32)
}

/// An EAPOL frame on a WPA3 association; the reply goes to `out`, `cap` bytes. Returns
/// (code << 16) | length: 0 = nothing, 1 = send the reply, 2 = send it and the link is up,
/// 3 = leave (the beacon was weakened).
#[no_mangle]
pub unsafe extern "C" fn ns_wpa3_on_eapol(f: *const u8, len: u32, out: *mut u8, cap: u32) -> u32 {
    let Some(j) = join() else { return 0 };
    if (cap as usize) < REPLY_MAX {
        return 0;
    }
    match j.on_eapol::<Chip>(core::slice::from_raw_parts(f, len as usize), &mut *(out as *mut [u8; REPLY_MAX])) {
        Step::Ignored => 0,
        Step::Send(n) => 1 << 16 | n as u32,
        Step::Up(n) => 2 << 16 | n as u32,
        Step::Downgraded => 3 << 16,
    }
}

/// A deauthentication, disassociation or action frame on a link with protected management
/// frames, or (`f` null) the time that passed. 0 = nothing, 0x10000 | n = send the n bytes in
/// `out` (64), 0x20000 | reason = the link is over.
#[no_mangle]
pub unsafe extern "C" fn ns_wpa3_on_mgmt(now_ms: u32, f: *const u8, len: u32, out: *mut u8) -> u32 {
    let Some(j) = join() else { return 0 };
    let f = (!f.is_null()).then(|| core::slice::from_raw_parts(f, len as usize));
    match j.on_mgmt(now_ms, f, &mut *(out as *mut [u8; MGMT_MAX])) {
        Act::None => 0,
        Act::Send(n) => 1 << 16 | n as u32,
        Act::Drop(r) => 2 << 16 | u32::from(r),
    }
}

/// A protected goodbye (64 bytes of room); its length, or 0 without such a link.
#[no_mangle]
pub unsafe extern "C" fn ns_wpa3_goodbye(reason: u32, out: *mut u8) -> u32 {
    link().filter(|l| l.protects_mgmt()).map_or(0, |l| l.goodbye(reason as u16, &mut *(out as *mut [u8; MGMT_MAX])) as u32)
}

/// For the log and the app: bits 0-15 the AP's status, 16-23 why the last WPA3 try ended
/// (`join::Why`), 24-27 what the network demands that we lack (`rsn::Unsupported`), 28 the
/// password is wrong, 29 the AP offers WPA3, 30 and takes WPA2 too.
#[no_mangle]
pub unsafe extern "C" fn ns_wpa3_verdict() -> u32 {
    let Some(j) = join() else { return 0 };
    let (why, status) = j.why();
    let (wpa3, wpa2) = j.offers();
    u32::from(status)
        | (why as u32) << 16
        | j.unsupported().map_or(0, |u| u as u32) << 24
        | u32::from(j.wrong_password()) << 28
        | u32::from(wpa3) << 29
        | u32::from(wpa3 && wpa2) << 30
}
