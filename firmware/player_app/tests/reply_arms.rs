//! Which reply each request gets from the player, read off the raw bytes (no generated
//! decoder). Built twice: against the host profile of the bindings and against the
//! firmware's, whose by-value ServerMessage leaves out the replies the player writes in
//! place (//shared/protocol/rust gen_main.rs). Both must answer the same.

use ffi::{lm_player_handle, lm_player_init};

fn varint(mut v: u64, o: &mut Vec<u8>) {
    while v >= 0x80 {
        o.push(v as u8 | 0x80);
        v >>= 7;
    }
    o.push(v as u8);
}

/// The reply's oneof arm to `arm {}` (an empty request): 0 for no reply.
fn ask(arm: u32) -> u64 {
    let mut f = Vec::new();
    varint((arm as u64) << 3 | 2, &mut f);
    f.push(0);
    let mut out = vec![0u8; 16384];
    let n = unsafe { lm_player_handle(f.as_ptr(), f.len(), 0, 0, out.as_mut_ptr(), out.len()) };
    assert!(n >= 0, "request {arm}: {n}");
    let (mut key, mut sh) = (0u64, 0);
    for &b in &out[..n as usize] {
        key |= ((b & 0x7f) as u64) << sh;
        sh += 7;
        if b < 0x80 {
            break;
        }
    }
    key >> 3
}

/// `message <name>`'s oneof arms: (name, number).
fn arms(proto: &str, name: &str) -> Vec<(String, u32)> {
    let b = proto.split(&format!("message {name} {{")).nth(1).unwrap();
    b[..b.find("\n}\n").unwrap()]
        .lines()
        .filter_map(|l| {
            let l = l.split("//").next().unwrap().trim();
            let (d, n) = l.strip_suffix(';')?.split_once('=')?;
            let mut d = d.split_whitespace();
            let (_, name) = (d.next()?, d.next()?);
            Some((name.to_string(), n.trim().parse().ok()?))
        })
        .collect()
}

include!("reply_arms_table.rs");

#[test]
fn every_request_gets_its_reply() {
    let proto = std::fs::read_to_string(std::env::var("PROTO").unwrap()).unwrap();
    let (req, rep) = (arms(&proto, "ClientMessage"), arms(&proto, "ServerMessage"));
    assert!(req.len() > 80 && rep.len() > 40);
    let mut got = String::new();
    for (name, n) in &req {
        lm_player_init(64);
        let r = ask(*n);
        let r = rep.iter().find(|a| a.1 as u64 == r).map_or("-", |a| a.0.as_str());
        got += &format!("{name} {r}\n");
    }
    assert!(got == TABLE, "replies changed:\n{got}");
}

/// A reply the firmware profile leaves out is one the table shows arriving, or one written
/// elsewhere (named here with where).
#[test]
fn every_reply_left_out_is_accounted_for() {
    let gen = std::fs::read_to_string(std::env::var("GEN").unwrap()).unwrap();
    let mut n = 0;
    for s in gen.split("\".ledmapper.v1.ServerMessage.").skip(1) {
        let arm = s.split('"').next().unwrap();
        n += 1;
        let answered = TABLE.lines().any(|l| l.split(' ').nth(1) == Some(arm));
        let elsewhere = ELSEWHERE.iter().any(|e| e.0 == arm);
        assert!(answered != elsewhere, "{arm}: answered {answered}, listed in ELSEWHERE {elsewhere}");
    }
    assert!(n >= 20, "{n} arms");
}
