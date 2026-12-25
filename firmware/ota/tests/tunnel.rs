//! The member-update tunnel (splanc_ota::tunnel, mesh-discovery-invite.md §19.2): a lossy,
//! duplicating, reordering link between a proxy and a loader; a replaying, forging
//! neighbour; a stranger's session.

use splanc_ota::tunnel::*;

const S: Session = Session { key: [7; 16], tag: 0x5150_0001 };

/// Deterministic xorshift.
struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    fn chance(&mut self, p: f64) -> bool {
        (self.next() % 10_000) as f64 / 10_000.0 < p
    }
}

fn msg(i: usize, len: usize) -> Vec<u8> {
    (0..len).map(|j| (i * 31 + j * 7) as u8).collect()
}

struct Run {
    delivered: Vec<Vec<u8>>,
    failed: usize,
    tx: SendStats,
    rx: RxStats,
    time_us: i64,
}

/// Send `msgs` through a link with `loss` per frame (both ways), duplicating and holding
/// back (reordering) some frames.
fn run(msgs: &[Vec<u8>], loss: f64, dup: f64, hold: f64, seed: u64) -> Run {
    let mut rng = Rng(seed);
    let mut tx = Sender::new(S);
    let mut rx = Receiver::new(S);
    let mut buf = vec![0u8; MAX_MSG];
    let mut delivered = Vec::new();
    let mut failed = 0;
    let mut t = 0i64;
    let mut held: Vec<Vec<u8>> = Vec::new();
    for m in msgs {
        assert!(tx.begin(m.len(), t));
        loop {
            t += 2_000; // one frame per 2 ms
            let mut f = vec![0u8; MAX_FRAME];
            let mut air: Vec<Vec<u8>> = Vec::new();
            if let Some(n) = tx.poll(t, m, &mut f) {
                if !rng.chance(loss) {
                    air.push(f[..n].to_vec());
                    if rng.chance(dup) {
                        air.push(f[..n].to_vec());
                    }
                }
            }
            if rng.chance(hold) {
                held.append(&mut air);
            } else if !held.is_empty() && rng.chance(0.5) {
                air.append(&mut held);
            }
            for fr in air {
                let mut out = vec![0u8; MAX_FRAME];
                let n = match rx.on_frame(&fr, &mut buf) {
                    RxEvent::Message(len) => {
                        delivered.push(buf[..len].to_vec());
                        let ack = [0xA0, delivered.len() as u8];
                        rx.reply(&ack, &mut out)
                    }
                    RxEvent::Duplicate => rx.resend(&mut out),
                    _ => 0,
                };
                if n > 0 && !rng.chance(loss) {
                    tx.on_frame(&out[..n]);
                }
            }
            match tx.state {
                SendState::Done => break,
                SendState::Failed => {
                    failed += 1;
                    break;
                }
                _ => {}
            }
        }
    }
    Run { delivered, failed, tx: tx.stats, rx: rx.stats, time_us: t }
}

#[test]
fn a_clean_link_delivers_every_message_once() {
    let msgs: Vec<_> = (0..20).map(|i| msg(i, 4096 + 40)).collect();
    let r = run(&msgs, 0.0, 0.0, 0.0, 1);
    assert_eq!(r.delivered, msgs);
    assert_eq!((r.failed, r.tx.retries, r.rx.duplicates), (0, 0, 0));
    // 3 frames per 4 KB chunk.
    assert_eq!(r.tx.frames, 60);
}

#[test]
fn loss_duplication_and_reordering_still_deliver_exactly_once_in_order() {
    let msgs: Vec<_> = (0..200).map(|i| msg(i, 1 + (i * 397) % 4200)).collect();
    for seed in 1..6 {
        let r = run(&msgs, 0.10, 0.10, 0.05, seed);
        assert_eq!(r.failed, 0, "seed {seed}");
        assert_eq!(r.delivered, msgs, "seed {seed}: each message once, in order");
        assert!(r.tx.retries > 0);
        eprintln!("seed {seed}: {:?} {:?} {:.1} s", r.tx, r.rx, r.time_us as f64 / 1e6);
    }
}

#[test]
fn a_dead_link_fails_after_the_retries() {
    let m = msg(0, 100);
    let mut tx = Sender::new(S);
    assert!(tx.begin(m.len(), 0));
    let mut f = [0u8; MAX_FRAME];
    let mut t = 0;
    let mut sent = 0;
    while tx.state != SendState::Failed {
        if tx.poll(t, &m, &mut f).is_some() {
            sent += 1;
        }
        t += 10_000;
        assert!(t < 10_000_000);
    }
    assert_eq!(sent, TRIES as usize);
    assert!(t >= RETRY_US * (TRIES as i64 - 1));
    // The next message may start.
    assert!(tx.begin(1, t));
}

#[test]
fn a_lost_reply_never_runs_the_message_twice() {
    let m = msg(3, 2000);
    let mut tx = Sender::new(S);
    let mut rx = Receiver::new(S);
    let mut buf = vec![0u8; MAX_MSG];
    let mut f = [0u8; MAX_FRAME];
    tx.begin(m.len(), 0);
    let mut runs = 0;
    let mut t = 0;
    for round in 0..2 {
        while let Some(n) = tx.poll(t, &m, &mut f) {
            match rx.on_frame(&f[..n], &mut buf) {
                RxEvent::Message(_) => {
                    runs += 1;
                    let mut out = [0u8; MAX_FRAME];
                    rx.reply(b"ok", &mut out); // lost
                }
                RxEvent::Duplicate if round == 1 => {
                    let mut out = [0u8; MAX_FRAME];
                    let k = rx.resend(&mut out);
                    assert_eq!(tx.on_frame(&out[..k]), Some(&b"ok"[..]));
                }
                _ => {}
            }
        }
        t += RETRY_US;
    }
    assert_eq!(runs, 1);
    assert_eq!(tx.state, SendState::Done);
}

#[test]
fn forged_replayed_and_foreign_frames_are_dropped() {
    let mut tx = Sender::new(S);
    let mut rx = Receiver::new(S);
    let mut buf = vec![0u8; MAX_MSG];
    let mut f = [0u8; MAX_FRAME];
    let m1 = msg(1, 50);
    tx.begin(m1.len(), 0);
    let n = tx.poll(0, &m1, &mut f).unwrap();
    let first = f[..n].to_vec();
    assert_eq!(rx.on_frame(&first, &mut buf), RxEvent::Message(50));
    let mut out = [0u8; MAX_FRAME];
    let k = rx.reply(b"s1", &mut out);
    assert!(tx.on_frame(&out[..k]).is_some());
    let m2 = msg(2, 60);
    tx.begin(m2.len(), 1);
    let n = tx.poll(1, &m2, &mut f).unwrap();
    assert_eq!(rx.on_frame(&f[..n], &mut buf), RxEvent::Message(60));
    // Replay of message 1: older than the last.
    assert_eq!(rx.on_frame(&first, &mut buf), RxEvent::Dropped(None));
    assert_eq!(rx.stats.replayed, 1);
    // A flipped payload bit: the MIC fails.
    let mut bad = f[..n].to_vec();
    bad[HEADER + 3] ^= 1;
    assert_eq!(rx.on_frame(&bad, &mut buf), RxEvent::Dropped(Some(Reject::Mic)));
    // A forged seq (the header is under the MIC too).
    let mut fwd = f[..n].to_vec();
    fwd[6] = 9;
    assert_eq!(rx.on_frame(&fwd, &mut buf), RxEvent::Dropped(Some(Reject::Mic)));
    // Another session (same key, another tag) and another key.
    let mut other = Sender::new(Session { tag: 0x5150_0002, ..S });
    other.begin(10, 0);
    let k = other.poll(0, &[0; 10], &mut f).unwrap();
    assert_eq!(rx.on_frame(&f[..k], &mut buf), RxEvent::Dropped(Some(Reject::Session)));
    let mut stranger = Sender::new(Session { key: [8; 16], ..S });
    for _ in 0..3 {
        stranger.begin(10, 0);
        let k = stranger.poll(0, &[0; 10], &mut f).unwrap();
        stranger.state = SendState::Done;
        assert_eq!(rx.on_frame(&f[..k], &mut buf), RxEvent::Dropped(Some(Reject::Mic)));
    }
    // Junk.
    assert_eq!(rx.on_frame(&[0x53, 0x54, 1, 2], &mut buf), RxEvent::Dropped(Some(Reject::Shape)));
    // The sender ignores a reply for another seq, and a forged one.
    let mut out = [0u8; MAX_FRAME];
    let k = rx.reply(b"s2", &mut out);
    let mut forged = out[..k].to_vec();
    forged[HEADER] ^= 1;
    assert_eq!(tx.on_frame(&forged), None);
    assert_eq!(tx.stats.rejected, 1);
    assert_eq!(tx.on_frame(&out[..k]), Some(&b"s2"[..]));
}

#[test]
fn limits() {
    let mut tx = Sender::new(S);
    assert!(!tx.begin(MAX_MSG + 1, 0));
    assert!(tx.begin(MAX_MSG, 0));
    assert!(!tx.begin(1, 0), "one message in flight");
    let mut rx = Receiver::new(S);
    let mut out = [0u8; MAX_FRAME];
    assert_eq!(rx.reply(b"x", &mut out), 0, "nothing to reply to yet");
    assert_eq!(rx.resend(&mut out), 0);
    // A whole MAX_MSG message.
    let m = msg(9, MAX_MSG);
    let mut buf = vec![0u8; MAX_MSG];
    let mut f = [0u8; MAX_FRAME];
    let mut got = None;
    while let Some(n) = tx.poll(0, &m, &mut f) {
        if let RxEvent::Message(len) = rx.on_frame(&f[..n], &mut buf) {
            got = Some(len);
        }
    }
    assert_eq!(got, Some(MAX_MSG));
    assert_eq!(buf, m);
}
