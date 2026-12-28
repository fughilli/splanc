//! Joining a network that offers WPA3: which way to try next, the frames to send, and the link
//! that comes of it.
//!
//! The owner calls [`Join::poll`] whenever the station has no association, and reports what
//! happened to it. The rules, in order:
//!  - A lamp must never be locked out. A network that takes both gets WPA3 first, then WPA2,
//!    then WPA3 again, and so on until one of them leases.
//!  - A network announced as WPA3 only is never tried with WPA2.
//!  - A wrong password is reported as one, whatever a later try died of.

use crate::link::{elements_digest, Act, Link, Step, MGMT_MAX, REPLY_MAX};
use crate::p256::Point;
use crate::rsn::{plan, sta_elements, Plan, Unsupported, STA_ELEMENTS_MAX};
use crate::{Event, Mac, Method, Prims, PweJob, PweStep, Sae, AUTH_BODY_MAX};

/// [`Prims`] and random numbers.
pub trait Platform: Prims {
    fn random(out: &mut [u8]);
}

/// How long a join waits for the AP's beacon (one about every 100 ms) before it goes by the
/// last one, or without any tries what has always been tried.
const LOOK_MS: u32 = 500;
/// An unanswered commit or confirm is sent again. An AP on a small chip needs a few 100 ms.
const RESEND_MS: u32 = 1_000;
const TRIES: u8 = 3;
/// Between two WPA3 tries on a network that takes nothing else.
const PAUSE_MS: u32 = 1_000;
/// WPA2 without any answer to its authentication: WPA3's turn again.
const PSK_SILENT_MS: u32 = 10_000;

/// Whom to join. A change of any of it starts over.
#[derive(Clone, Copy, PartialEq, Eq)]
pub struct Target {
    pub ap: Mac,
    pub own: Mac,
    ssid: [u8; 32],
    pass: [u8; 64],
    ssid_len: u8,
    pass_len: u8,
}

impl Target {
    pub fn new(ap: Mac, own: Mac, ssid: &[u8], pass: &[u8]) -> Target {
        let (s, p) = (ssid.len().min(32), pass.len().min(64));
        let mut t = Target { ap, own, ssid: [0; 32], pass: [0; 64], ssid_len: s as u8, pass_len: p as u8 };
        t.ssid[..s].copy_from_slice(&ssid[..s]);
        t.pass[..p].copy_from_slice(&pass[..p]);
        t
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Do {
    /// Nothing now: call again.
    Wait,
    /// Join with WPA2, as every network was joined before WPA3.
    Psk,
    /// Send an Authentication frame with this many bytes of body.
    Auth(usize),
    /// Send the Association Request, with [`Join::elements`].
    Associate,
}

/// Why the last WPA3 try ended; for the log, and what the app is told.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum Why {
    Nothing = 0,
    WrongPassword = 1,
    Silent = 2,
    /// The AP refused the authentication.
    Refused = 3,
    /// Association, handshake or address didn't come about.
    NoLink = 4,
    /// Message 3 and the beacon disagree.
    Downgraded = 5,
}

#[allow(clippy::large_enum_variant)] // one per lamp, in place on the heap
enum Phase {
    /// Waiting for a beacon, since then; WPA2 meanwhile if it takes long.
    Look(Option<u32>),
    Psk(Option<u32>),
    Pause(u32),
    Pwe(PweJob),
    /// The password element is there: commit.
    Commit,
    Auth { sae: Sae, sent_ms: u32, tries: u8 },
    Link(Link),
}

pub struct Join {
    target: Target,
    /// By the newest beacon, and whether that came since this join began.
    plan: Option<Plan>,
    fresh: bool,
    digest: [u8; 32],
    /// The password element, once derived, and how.
    pwe: Option<(Method, Point)>,
    phase: Phase,
    /// This link got an address.
    leased: bool,
    why: Why,
    status: u16,
    wrong_password: bool,
}

impl Join {
    pub fn new(target: Target) -> Join {
        Join {
            target,
            plan: None,
            fresh: false,
            digest: [0; 32],
            pwe: None,
            phase: Phase::Look(None),
            leased: false,
            why: Why::Nothing,
            status: 0,
            wrong_password: false,
        }
    }

    /// Start over if the network, the password, the AP or our own address changed.
    pub fn retarget(&mut self, target: &Target) {
        if self.target != *target {
            *self = Join::new(*target);
        }
    }

    /// The elements of a beacon or probe response from the target AP. A try goes on by the
    /// one it began with.
    pub fn on_beacon<P: Prims>(&mut self, ies: &[u8]) {
        if matches!(self.phase, Phase::Look(_) | Phase::Psk(_) | Phase::Pause(_)) {
            self.plan = Some(plan(ies));
            self.fresh = true;
            self.digest = elements_digest::<P>(ies);
        }
    }

    /// No association: what to do now. Call often; the calls that derive the password element
    /// are the long ones. `out` takes the frame's body, from the algorithm number on.
    pub fn poll<P: Platform>(&mut self, now_ms: u32, out: &mut [u8; AUTH_BODY_MAX]) -> Do {
        let past = |t: u32, ms: u32| now_ms.wrapping_sub(t) >= ms;
        match &mut self.phase {
            Phase::Look(since) => {
                let waited = past(*since.get_or_insert(now_ms), LOOK_MS);
                match self.plan {
                    Some(_) if self.fresh || waited => self.start(now_ms),
                    None if waited => Do::Psk,
                    _ => Do::Wait,
                }
            }
            Phase::Psk(since) => {
                let silent = past(*since.get_or_insert(now_ms), PSK_SILENT_MS);
                match self.plan {
                    Some(Plan::Sae { psk_too, .. }) if silent || !psk_too => self.start(now_ms),
                    _ => Do::Psk,
                }
            }
            Phase::Pause(since) => {
                if past(*since, PAUSE_MS) {
                    return self.start(now_ms);
                }
                Do::Wait
            }
            Phase::Pwe(job) => match job.step::<P>() {
                PweStep::More => Do::Wait,
                PweStep::Ready(p) => {
                    self.pwe = Some((job.method, p));
                    self.commit::<P>(now_ms, out)
                }
                PweStep::Failed => self.fail(now_ms, Why::Refused, 0),
            },
            Phase::Commit => self.commit::<P>(now_ms, out),
            Phase::Auth { sae, sent_ms, tries } => {
                if !past(*sent_ms, RESEND_MS) {
                    return Do::Wait;
                }
                if *tries >= TRIES {
                    return self.fail(now_ms, Why::Silent, 0);
                }
                *tries += 1;
                *sent_ms = now_ms;
                Do::Auth(sae.write::<P>(out))
            }
            // The owner is back at the start without having said why.
            Phase::Link(_) => {
                self.ended(now_ms);
                Do::Wait
            }
        }
    }

    /// Begin a try, by the newest beacon.
    fn start(&mut self, now_ms: u32) -> Do {
        let Some(Plan::Sae { hash_to_element: h2e, .. }) = self.plan else {
            // Including networks nothing here can join: this parser may be wrong, the AP isn't.
            self.phase = Phase::Psk(Some(now_ms));
            return Do::Psk;
        };
        let t = &self.target;
        let method = if h2e { Method::HashToElement } else { Method::HuntAndPeck };
        self.phase = if self.pwe.is_some_and(|p| p.0 == method) {
            Phase::Commit
        } else {
            Phase::Pwe(PweJob::new(method, &t.ssid[..t.ssid_len as usize], &t.pass[..t.pass_len as usize], &t.own, &t.ap))
        };
        Do::Wait
    }

    fn commit<P: Platform>(&mut self, now_ms: u32, out: &mut [u8; AUTH_BODY_MAX]) -> Do {
        let Some((method, pwe)) = self.pwe else { return Do::Wait };
        let mut r = [[0u8; 32]; 2];
        // Nearly always the first draw does.
        for _ in 0..4 {
            P::random(&mut r[0]);
            P::random(&mut r[1]);
            if let Some(mut sae) = Sae::new::<P>(method, &pwe, &r[0], &r[1]) {
                let n = sae.write::<P>(out);
                self.phase = Phase::Auth { sae, sent_ms: now_ms, tries: 1 };
                return Do::Auth(n);
            }
        }
        self.fail(now_ms, Why::Refused, 0)
    }

    /// An Authentication frame from the AP during a WPA3 try: its body.
    pub fn on_auth<P: Platform>(&mut self, now_ms: u32, body: &[u8], out: &mut [u8; AUTH_BODY_MAX]) -> Do {
        let Phase::Auth { sae, sent_ms, tries } = &mut self.phase else { return Do::Wait };
        match sae.on_auth::<P>(body) {
            Event::Ignored => Do::Wait,
            Event::Send => {
                (*sent_ms, *tries) = (now_ms, 1);
                Do::Auth(sae.write::<P>(out))
            }
            Event::Accepted => {
                let mut nonce = [0; 32];
                P::random(&mut nonce);
                let mut e = [0; STA_ELEMENTS_MAX];
                let (n, mfp) = self.elements(&mut e);
                let Phase::Auth { sae, .. } = &self.phase else { return Do::Wait };
                let link = Link::new(sae.pmk(), self.target.ap, self.target.own, nonce, &e[..n], self.digest, mfp);
                self.phase = Phase::Link(link);
                self.leased = false;
                Do::Associate
            }
            Event::WrongPassword => {
                self.wrong_password = true;
                self.fail(now_ms, Why::WrongPassword, 0)
            }
            Event::Refused(s) => self.fail(now_ms, Why::Refused, s),
        }
    }

    /// This try is over: WPA2's turn, or a pause where there is only WPA3.
    fn fail(&mut self, now_ms: u32, why: Why, status: u16) -> Do {
        (self.why, self.status) = (why, status);
        if matches!(self.plan, Some(Plan::Sae { psk_too: false, .. })) {
            self.phase = Phase::Pause(now_ms);
            return Do::Wait;
        }
        self.phase = Phase::Psk(None);
        Do::Psk
    }

    /// The association ended or didn't come about, whichever way it was tried.
    pub fn ended(&mut self, now_ms: u32) {
        let again = match self.phase {
            Phase::Look(_) => self.plan.is_some(),
            Phase::Link(_) | Phase::Psk(_) if self.leased => true,
            Phase::Link(_) => {
                let why = if self.why == Why::Downgraded { Why::Downgraded } else { Why::NoLink };
                self.fail(now_ms, why, 0);
                false
            }
            // WPA2 had its turn.
            Phase::Psk(_) => matches!(self.plan, Some(Plan::Sae { .. })),
            _ => false,
        };
        if again {
            self.phase = Phase::Look(None);
            self.fresh = !self.leased && self.fresh;
        }
        self.leased = false;
    }

    /// The join is complete: the lamp has an address.
    pub fn leased(&mut self) {
        self.leased = true;
        self.why = Why::Nothing;
        self.wrong_password = false;
    }

    /// The RSN and RSNX elements for the Association Request of a WPA3 try; and whether
    /// management frames will be protected.
    pub fn elements(&self, out: &mut [u8; STA_ELEMENTS_MAX]) -> (usize, bool) {
        let Some(Plan::Sae { hash_to_element, mfpr, mfp, .. }) = self.plan else { return (0, false) };
        (sta_elements(mfpr, hash_to_element, out), mfp)
    }

    /// Whether the next [`Join::poll`] has more of the password element to derive.
    pub fn deriving(&self) -> bool {
        matches!(self.phase, Phase::Pwe(_) | Phase::Commit)
    }

    /// Whether the AP's Authentication frames are for [`Join::on_auth`].
    pub fn authenticating(&self) -> bool {
        matches!(self.phase, Phase::Auth { .. })
    }

    /// The WPA3 link, being built or up.
    pub fn link(&mut self) -> Option<&mut Link> {
        match &mut self.phase {
            Phase::Link(l) => Some(l),
            _ => None,
        }
    }

    /// An EAPOL frame on a WPA3 association.
    pub fn on_eapol<P: Prims>(&mut self, f: &[u8], out: &mut [u8; REPLY_MAX]) -> Step {
        let Some(l) = self.link() else { return Step::Ignored };
        let s = l.on_eapol::<P>(f, out);
        if s == Step::Downgraded {
            self.why = Why::Downgraded;
        }
        s
    }

    /// A management frame, or (`None`) the time that passed, on a WPA3 link.
    pub fn on_mgmt(&mut self, now_ms: u32, f: Option<&[u8]>, out: &mut [u8; MGMT_MAX]) -> Act {
        match (self.link(), f) {
            (Some(l), Some(f)) => l.on_mgmt(now_ms, f, out),
            (Some(l), None) => l.tick(now_ms, out),
            _ => Act::None,
        }
    }

    /// Why the last WPA3 try ended, with the AP's status if it gave one.
    pub fn why(&self) -> (Why, u16) {
        (self.why, self.status)
    }

    /// The AP showed in this join that the password is another one.
    pub fn wrong_password(&self) -> bool {
        self.wrong_password
    }

    /// What this network demands that this stack hasn't got.
    pub fn unsupported(&self) -> Option<Unsupported> {
        match self.plan {
            Some(Plan::Unsupported(u)) => Some(u),
            _ => None,
        }
    }

    /// Whether the AP offers WPA3, and whether it takes WPA2 too.
    pub fn offers(&self) -> (bool, bool) {
        match self.plan {
            Some(Plan::Sae { psk_too, .. }) => (true, psk_too),
            _ => (false, true),
        }
    }
}

#[cfg(test)]
#[path = "join_tests.rs"]
mod tests;
