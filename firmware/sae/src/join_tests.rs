//! Whole joins against a simulated AP that runs SAE and the handshake.

use super::*;
use crate::link::tests::{Ap, AP, RSN, RSNX, STA};
use crate::soft::Soft;
use std::cell::Cell;

thread_local!(static SEED: Cell<u64> = const { Cell::new(0x1234_5678_9abc_def1) });

impl Platform for Soft {
    fn random(out: &mut [u8]) {
        for b in out {
            let mut x = SEED.get();
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            SEED.set(x);
            *b = (x >> 24) as u8;
        }
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Net {
    Wpa3,
    Mixed,
    Wpa2,
}

/// An AP with its own idea of the password, and faults.
struct Sim {
    net: Net,
    h2e: bool,
    pass: &'static [u8],
    /// WPA3 has another password than WPA2, or doesn't work at all.
    sae_dead: bool,
    /// The AP sends no beacon the lamp hears.
    quiet: bool,
    sae: Option<Sae>,
    pwe: Option<Point>,
    psk_tries: u32,
    sae_tries: u32,
}

const PASS: &[u8] = b"correct horse";

fn sim(net: Net) -> Sim {
    Sim { net, h2e: true, pass: PASS, sae_dead: false, quiet: false, sae: None, pwe: None, psk_tries: 0, sae_tries: 0 }
}

impl Sim {
    fn method(&self) -> Method {
        if self.h2e { Method::HashToElement } else { Method::HuntAndPeck }
    }
    fn ies(&self) -> Vec<u8> {
        let mut rsn = RSN.to_vec();
        match self.net {
            Net::Wpa3 => {}
            Net::Mixed => rsn = [&[48, 30][..], &RSN[2..14], &[2, 0, 0, 0x0f, 0xac, 2], &RSN[16..20], &[0x8c, 0], &RSN[22..]].concat(),
            Net::Wpa2 => rsn = [&[48, 20][..], &RSN[2..16], &[0, 0x0f, 0xac, 2, 0, 0]].concat(),
        }
        [&[0, 1, b'x'][..], &rsn, if self.h2e { &RSNX[..] } else { &[] }].concat()
    }
    fn pwe(&mut self) -> Point {
        let m = self.method();
        *self.pwe.get_or_insert_with(|| {
            let mut j = PweJob::new(m, b"x", self.pass, &AP, &STA);
            loop {
                if let PweStep::Ready(p) = j.step::<Soft>() {
                    return p;
                }
            }
        })
    }
    /// The lamp's Authentication frame; what comes back.
    fn auth(&mut self, body: &[u8]) -> Vec<Vec<u8>> {
        let mut out = [0; AUTH_BODY_MAX];
        if self.sae_dead || self.net == Net::Wpa2 {
            return vec![];
        }
        if body[2] == 1 {
            self.sae_tries += 1;
            let p = self.pwe();
            let mut s = Sae::new::<Soft>(self.method(), &p, &[3; 32], &[5; 32]).unwrap();
            let n = s.write::<Soft>(&mut out);
            let c = out[..n].to_vec();
            assert_eq!(s.on_auth::<Soft>(body), Event::Send);
            self.sae = Some(s);
            return vec![c];
        }
        let s = self.sae.as_mut().unwrap();
        let n = s.write::<Soft>(&mut out);
        match s.on_auth::<Soft>(body) {
            Event::Accepted => vec![out[..n].to_vec()],
            Event::WrongPassword => vec![vec![3, 0, 2, 0, 15, 0]],
            e => panic!("{e:?}"),
        }
    }
}

#[derive(Debug, PartialEq)]
enum End {
    Wpa3,
    Wpa2,
    None,
}

/// Run until there is a link or the time is up. As the transport does it: a WPA2 join that
/// fails ends after a second.
fn run(j: &mut Join, ap: &mut Sim, now: &mut u32, for_ms: u32) -> End {
    let t0 = *now;
    let mut out = [0; AUTH_BODY_MAX];
    while now.wrapping_sub(t0) < for_ms {
        *now = now.wrapping_add(20);
        if !ap.quiet && *now % 100 < 20 {
            j.on_beacon::<Soft>(&ap.ies());
        }
        let mut d = j.poll::<Soft>(*now, &mut out);
        loop {
            match d {
                Do::Wait => break,
                Do::Psk => {
                    ap.psk_tries += 1;
                    if ap.net != Net::Wpa3 && ap.pass == PASS {
                        return End::Wpa2;
                    }
                    *now = now.wrapping_add(1000);
                    if !ap.quiet {
                        j.on_beacon::<Soft>(&ap.ies());
                    }
                    j.ended(*now);
                    break;
                }
                Do::Auth(n) => {
                    d = Do::Wait;
                    for f in ap.auth(&out[..n]) {
                        d = j.on_auth::<Soft>(*now, &f, &mut out);
                    }
                }
                Do::Associate => {
                    let mut e = [0; STA_ELEMENTS_MAX];
                    let (n, mfp) = j.elements(&mut e);
                    let mut h = Ap::new();
                    h.pmk = *ap.sae.as_ref().unwrap().pmk();
                    let mut r = [0; REPLY_MAX];
                    let Step::Send(m) = j.on_eapol::<Soft>(&h.m1(), &mut r) else { panic!() };
                    h.on_m2(&r[..m], &e[..n]);
                    let m3 = h.m3(&ap.ies()[3..], mfp);
                    if let Step::Up(m) = j.on_eapol::<Soft>(&m3, &mut r) {
                        h.check(&r[..m]);
                        return End::Wpa3;
                    }
                    j.ended(*now);
                    break;
                }
            }
        }
    }
    End::None
}

fn join() -> Join {
    Join::new(Target::new(AP, STA, b"x", PASS))
}

#[test]
fn wpa3_first_and_again_after_a_drop() {
    for (net, h2e) in [(Net::Wpa3, true), (Net::Wpa3, false), (Net::Mixed, true), (Net::Mixed, false)] {
        let (mut j, mut ap, mut now) = (join(), sim(net), u32::MAX - 3000);
        ap.h2e = h2e;
        assert_eq!(run(&mut j, &mut ap, &mut now, 5000), End::Wpa3);
        j.leased();
        j.ended(now);
        assert_eq!(run(&mut j, &mut ap, &mut now, 1000), End::Wpa3, "the element is kept");
        assert_eq!((ap.psk_tries, ap.sae_tries, j.why()), (0, 2, (Why::Nothing, 0)));
    }
}

#[test]
fn a_wpa2_network_is_joined_as_ever() {
    let (mut j, mut ap, mut now) = (join(), sim(Net::Wpa2), 0);
    assert_eq!(run(&mut j, &mut ap, &mut now, 300), End::Wpa2);
    // Also if its beacon isn't heard, or can't be read.
    let (mut j, mut now) = (join(), 0);
    ap.quiet = true;
    assert_eq!(run(&mut j, &mut ap, &mut now, 1200), End::Wpa2);
    let mut j = join();
    j.on_beacon::<Soft>(&[48, 3, 1, 0, 9]);
    assert_eq!(j.poll::<Soft>(0, &mut [0; AUTH_BODY_MAX]), Do::Psk);
}

#[test]
fn a_mixed_network_whose_wpa3_fails_is_joined_with_wpa2() {
    let (mut j, mut ap, mut now) = (join(), sim(Net::Mixed), 0);
    ap.sae_dead = true;
    assert_eq!(run(&mut j, &mut ap, &mut now, 5000), End::Wpa2);
    assert_eq!(j.why(), (Why::Silent, 0));
    // The next join starts with WPA3 again.
    j.leased();
    j.ended(now);
    ap.sae_dead = false;
    assert_eq!(run(&mut j, &mut ap, &mut now, 2000), End::Wpa3);
}

#[test]
fn an_unheard_mixed_network_changes_to_wpa3_once_heard() {
    let (mut j, mut ap, mut now) = (join(), sim(Net::Wpa3), 0);
    ap.quiet = true;
    assert_eq!(run(&mut j, &mut ap, &mut now, 3000), End::None);
    ap.quiet = false;
    let blind = ap.psk_tries;
    assert_eq!(run(&mut j, &mut ap, &mut now, 3000), End::Wpa3);
    assert!(ap.psk_tries <= blind + 1);
}

#[test]
fn a_wrong_password_is_said_and_wpa2_only_tried_where_offered() {
    for net in [Net::Wpa3, Net::Mixed] {
        let (mut j, mut ap, mut now) = (join(), sim(net), 0);
        ap.pass = b"another one";
        assert_eq!(run(&mut j, &mut ap, &mut now, 10_000), End::None);
        assert!(j.wrong_password());
        assert_eq!(ap.psk_tries > 0, net == Net::Mixed);
        assert!(ap.sae_tries >= 3, "goes on trying: {}", ap.sae_tries);
        // The right one, typed in later.
        ap.pass = PASS;
        ap.pwe = None;
        assert_eq!(run(&mut j, &mut ap, &mut now, 5000), End::Wpa3);
        j.leased();
        assert!(!j.wrong_password());
    }
}

#[test]
fn a_new_target_starts_over() {
    let (mut j, mut ap, mut now) = (join(), sim(Net::Wpa3), 0);
    assert_eq!(run(&mut j, &mut ap, &mut now, 5000), End::Wpa3);
    j.retarget(&Target::new(AP, STA, b"x", PASS));
    assert!(j.link().is_some());
    j.retarget(&Target::new(AP, STA, b"x", b"correct horsf"));
    assert!(j.link().is_none() && j.pwe.is_none());
}

#[test]
fn a_changed_router_is_followed() {
    let (mut j, mut ap, mut now) = (join(), sim(Net::Wpa3), 0);
    assert_eq!(run(&mut j, &mut ap, &mut now, 5000), End::Wpa3);
    j.leased();
    for net in [Net::Wpa2, Net::Mixed, Net::Wpa3] {
        j.ended(now);
        ap.net = net;
        let want = if net == Net::Wpa2 { End::Wpa2 } else { End::Wpa3 };
        assert_eq!(run(&mut j, &mut ap, &mut now, 8000), want);
        j.leased();
    }
}
