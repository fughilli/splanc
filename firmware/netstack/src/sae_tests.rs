//! SAE against the standard's vectors (IEEE 802.11-2020 annex J.10, as in hostapd's module
//! tests), against itself, and against garbage.

use super::soft::Soft;
use super::*;

fn hex(parts: &[&str]) -> Vec<u8> {
    let s = parts.concat();
    (0..s.len() / 2).map(|i| u8::from_str_radix(&s[2 * i..2 * i + 2], 16).unwrap()).collect()
}

fn arr<const N: usize>(parts: &[&str]) -> [u8; N] {
    hex(parts).try_into().unwrap()
}

/// A small deterministic generator (xorshift).
struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    fn bytes<const N: usize>(&mut self) -> [u8; N] {
        core::array::from_fn(|_| self.next() as u8)
    }
}

const STA: Mac = [0x4d, 0x3f, 0x2f, 0xff, 0xe3, 0x87];
const AP: Mac = [0xa5, 0xd8, 0xaa, 0x95, 0x8e, 0x3c];
const PASS: &[u8] = b"mekmitasdigoat";

fn pwe(method: Method, ssid: &[u8], pass: &[u8], own: &Mac, peer: &Mac) -> Point {
    let mut j = PweJob::new(method, ssid, pass, own, peer);
    for _ in 0..256 {
        match j.step::<Soft>() {
            PweStep::More => {}
            PweStep::Ready(p) => return p,
            PweStep::Failed => break,
        }
    }
    panic!("no password element");
}

#[test]
fn sha256_vector() {
    assert_eq!(
        Soft::sha256(&[b"a", b"bc"]).to_vec(),
        hex(&["ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"])
    );
}

/// J.10: hunting and pecking, the commit, and the keys.
#[test]
fn annex_j_hunting_and_pecking() {
    let p = pwe(Method::HuntAndPeck, b"byteme", PASS, &STA, &AP);
    let rand = arr(&["992465fd3daa3c60aa6565b7f62a2a7f2e12dd12f198faf4fbed89d7ff1ace94"]);
    let mask = arr(&["9507a90f777a044d6a0830b91ea3d5dd70bece44e1acffb86983b5e1bf9fb322"]);
    let mut sae = Sae::new::<Soft>(Method::HuntAndPeck, &p, &rand, &mask).unwrap();
    let mut out = [0u8; AUTH_BODY_MAX];
    let n = sae.write::<Soft>(&mut out);
    assert_eq!(out[..6], [3, 0, 1, 0, 0, 0]);
    let commit = hex(&[
        "13002e2c0f0db52440ad146d967114ce005ce1eab0aa2c2e5c2871b774f6c257",
        "5c65d5ad9e00829707aa36ba8b859738fc961d08243505f47c035376d7ac4bc8",
        "d7b95083bf43827d0fc31ed778dd3671fd21a46d1091d64b6f9a1e1272621325",
        "dbe1",
    ]);
    assert_eq!(out[6..n], commit[..]);
    let mut peer = vec![3, 0, 1, 0, 0, 0];
    peer.extend(hex(&[
        "1300591b96f3397fb945100848e7b550543b6720d88337ee93fc49fd6df7e08b",
        "5223e71b9bb048d3873f20556953a96c91536fd8ee6ca9b4a68a148b056a909b",
        "e03e83ae208f60f8ef5537858074db06687032399862999b511e0a1552a5fea3",
        "17c2",
    ]));
    assert_eq!(sae.on_auth::<Soft>(&peer), Event::Send);
    assert_eq!(sae.kck.to_vec(), hex(&["1e733f6d9bd53256287304338831b09a39406d121017073a5c30db36f36cb81a"]));
    assert_eq!(sae.pmk().to_vec(), hex(&["4e4dfab1a2dd8ac1a91790f953faaa452ae5c6873ab75b63605ba663f8a7fe59"]));
    assert_eq!(sae.pmkid().to_vec(), hex(&["8747a600eea3f9f22475df58ca1e5498"]));
}

/// J.10's hash-to-element password element. The vector uses a password identifier, which lamps
/// don't support: it only extends the hashed password.
#[test]
fn annex_j_hash_to_element() {
    let (a, b) = ([0x00, 0x09, 0x5b, 0x66, 0xec, 0x1e], [0x00, 0x0b, 0x6b, 0xd9, 0x02, 0x46]);
    let want = hex(&[
        "c93049b9e64000f848201649e999f2b5c22dea69b5632c9df4d633b8aa1f6c1e",
        "73634e94b53d82e7383a8d258199d9dc1a5ee8269d060382ccbf33e614ff59a0",
    ]);
    let pass = [PASS, b"psk4internet"].concat();
    assert_eq!(pwe(Method::HashToElement, b"byteme", &pass, &a, &b).to_be().to_vec(), want);
    // Either side derives the same element.
    assert_eq!(pwe(Method::HashToElement, b"byteme", &pass, &b, &a).to_be().to_vec(), want);
}

/// One side of an exchange. The AP here is a second [`Sae`]: the protocol is symmetric.
fn side(method: Method, pass: &[u8], own: &Mac, peer: &Mac, rng: &mut Rng) -> Sae {
    let p = pwe(method, b"net", pass, own, peer);
    Sae::new::<Soft>(method, &p, &rng.bytes(), &rng.bytes()).unwrap()
}

fn frame(s: &mut Sae) -> Vec<u8> {
    let mut out = [0u8; AUTH_BODY_MAX];
    let n = s.write::<Soft>(&mut out);
    out[..n].to_vec()
}

#[test]
fn both_sides_agree() {
    let mut rng = Rng(1);
    for method in [Method::HuntAndPeck, Method::HashToElement] {
        let mut sta = side(method, PASS, &STA, &AP, &mut rng);
        let mut ap = side(method, PASS, &AP, &STA, &mut rng);
        let (c1, c2) = (frame(&mut sta), frame(&mut ap));
        assert_eq!(sta.on_auth::<Soft>(&c2), Event::Send);
        assert_eq!(ap.on_auth::<Soft>(&c1), Event::Send);
        // A repeated commit asks for the confirm again; the counter in it goes up.
        let f1 = frame(&mut sta);
        assert_eq!(sta.on_auth::<Soft>(&c2), Event::Send);
        let again = frame(&mut sta);
        assert_eq!((f1[6], again[6]), (1, 2));
        assert_eq!(ap.on_auth::<Soft>(&again), Event::Accepted);
        // A whole exchange, both ways (an AP writes its confirm before it checks ours).
        let mut ap2 = side(method, PASS, &AP, &STA, &mut Rng(9));
        let mut sta2 = side(method, PASS, &STA, &AP, &mut Rng(10));
        let (c1, c2) = (frame(&mut sta2), frame(&mut ap2));
        sta2.on_auth::<Soft>(&c2);
        ap2.on_auth::<Soft>(&c1);
        let (f1, f2) = (frame(&mut sta2), frame(&mut ap2));
        assert_eq!(ap2.on_auth::<Soft>(&f1), Event::Accepted);
        assert_eq!(sta2.on_auth::<Soft>(&[f2, vec![0; 4]].concat()), Event::Accepted);
        assert_eq!((sta2.pmk(), sta2.pmkid()), (ap2.pmk(), ap2.pmkid()));
        assert_ne!(sta2.pmk(), &[0; 32]);
        assert_eq!(sta2.on_auth::<Soft>(&c2), Event::Ignored);
    }
}

#[test]
fn another_password_is_told_apart() {
    let mut rng = Rng(2);
    let mut sta = side(Method::HuntAndPeck, b"wrong password", &STA, &AP, &mut rng);
    let mut ap = side(Method::HuntAndPeck, PASS, &AP, &STA, &mut rng);
    let (c1, c2) = (frame(&mut sta), frame(&mut ap));
    sta.on_auth::<Soft>(&c2);
    ap.on_auth::<Soft>(&c1);
    let confirm = frame(&mut ap);
    assert_eq!(sta.on_auth::<Soft>(&[3, 0, 2, 0, 15, 0]), Event::WrongPassword);
    assert_eq!(sta.on_auth::<Soft>(&[3, 0, 2, 0, 1, 0]), Event::Refused(1));
    assert_eq!(sta.on_auth::<Soft>(&confirm), Event::WrongPassword);
}

#[test]
fn anti_clogging_tokens() {
    let mut rng = Rng(3);
    let token: Vec<u8> = (0..32).collect();
    let mut sta = side(Method::HuntAndPeck, PASS, &STA, &AP, &mut rng);
    let plain = frame(&mut sta);
    assert_eq!(sta.on_auth::<Soft>(&[&[3, 0, 1, 0, 76, 0, 19, 0], &token[..]].concat()), Event::Send);
    assert_eq!(frame(&mut sta), [&plain[..8], &token, &plain[8..]].concat());

    let mut sta = side(Method::HashToElement, PASS, &STA, &AP, &mut rng);
    let plain = frame(&mut sta);
    assert_eq!(plain[4..6], [126, 0]);
    let element = [&[255, 33, 93], &token[..]].concat();
    assert_eq!(sta.on_auth::<Soft>(&[&[3, 0, 1, 0, 76, 0, 19, 0], &element[..]].concat()), Event::Send);
    assert_eq!(frame(&mut sta), [&plain[..], &element].concat());
    // The longest token fits; a longer one, a cut element and an empty one don't count.
    let long = |n: usize| [vec![3, 0, 1, 0, 76, 0, 19, 0, 255, n as u8 + 1, 93], vec![7; n]].concat();
    assert_eq!(sta.on_auth::<Soft>(&long(TOKEN_MAX)), Event::Send);
    assert_eq!(frame(&mut sta).len(), AUTH_BODY_MAX);
    assert_eq!(sta.on_auth::<Soft>(&long(TOKEN_MAX + 1)), Event::Ignored);
    assert_eq!(sta.on_auth::<Soft>(&long(40)[..30]), Event::Ignored);
    assert_eq!(sta.on_auth::<Soft>(&[3, 0, 1, 0, 76, 0, 19, 0, 255, 0, 93]), Event::Ignored);
}

/// Commits an attacker picks to force a known secret: out of range, off the curve, our own.
#[test]
fn bad_commits_are_ignored() {
    let mut rng = Rng(4);
    let mut sta = side(Method::HuntAndPeck, PASS, &STA, &AP, &mut rng);
    let own = frame(&mut sta);
    assert_eq!(sta.on_auth::<Soft>(&own), Event::Ignored);
    let good = frame(&mut side(Method::HuntAndPeck, PASS, &AP, &STA, &mut rng));
    let with = |at: usize, b: &[u8]| {
        let mut f = good.clone();
        f[at..at + b.len()].copy_from_slice(b);
        f
    };
    let order = hex(&["ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551"]);
    let mut one = [0u8; 32];
    one[31] = 1;
    for bad in [
        with(8, &[0; 32]),
        with(8, &one),
        with(8, &order),
        with(8, &[0xff; 32]),
        with(40, &[0; 64]),
        with(40, &p256::P_BE),
        with(72, &one),
        with(6, &[20, 0]),
        with(4, &[126, 0]),
        good[..103].to_vec(),
    ] {
        assert_eq!(sta.on_auth::<Soft>(&bad), Event::Ignored);
    }
    assert_eq!(sta.on_auth::<Soft>(&with(4, &[77, 0])), Event::Refused(77));
    // None of them spoiled the exchange.
    assert_eq!(sta.on_auth::<Soft>(&good), Event::Send);
}

/// Whatever arrives from the air: no panic, no false success.
#[test]
fn garbage_never_panics_or_succeeds() {
    let mut rng = Rng(5);
    let fresh = |rng: &mut Rng, m| {
        let p = Point::from_be(&g()).unwrap();
        Sae::new::<Soft>(m, &p, &rng.bytes(), &rng.bytes()).unwrap()
    };
    let mut sae = fresh(&mut rng, Method::HuntAndPeck);
    let mut good = frame(&mut fresh(&mut rng, Method::HuntAndPeck));
    for round in 0..200_000u32 {
        if round % 10_000 == 0 {
            let m = if round % 20_000 == 0 { Method::HuntAndPeck } else { Method::HashToElement };
            sae = fresh(&mut rng, m);
            good = frame(&mut fresh(&mut rng, m));
        }
        let mut f = good.clone();
        for _ in 0..rng.next() % 6 {
            f[rng.next() as usize % 8] = [0, 1, 2, 3, 15, 19, 76, 126][rng.next() as usize % 8];
        }
        f.extend(rng.bytes::<200>());
        f.truncate(rng.next() as usize % 300);
        assert_ne!(sae.on_auth::<Soft>(&f), Event::Accepted);
    }
}

fn g() -> [u8; 64] {
    arr(&[
        "6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296",
        "4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5",
    ])
}

#[test]
fn point_arithmetic() {
    let g = Point::from_be(&g()).unwrap();
    assert_eq!(
        g.add(&g).unwrap().to_be().to_vec(),
        hex(&[
            "7cf27b188d034f7e8a52380304b51ac3c08969e277f21b35a60b48fc47669978",
            "07775510db8ed040293d9ac69f7430dbba7dade63ce982299e04b79d227873d1",
        ])
    );
    assert!(g.add(&g.neg()).is_none());
    // r * G is infinity, (r - 1) * G = -G.
    let mut k = p256::from_be(&arr(&["ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551"]));
    assert!(Soft::mul(&k, &g).is_none());
    k[0] -= 1;
    assert_eq!(Soft::mul(&k, &g).unwrap().to_be(), g.neg().to_be());
    // (a + b) G = a G + b G, with the sum taken mod r.
    let mut rng = Rng(6);
    for _ in 0..20 {
        let (mut a, mut b) = (rng.bytes::<32>(), rng.bytes::<32>());
        (a[0], b[0]) = (a[0] & 0xfe, b[0] & 0xfe);
        let (a, b) = (p256::from_be(&a), p256::from_be(&b));
        let sum = Soft::mul(&a, &g).unwrap().add(&Soft::mul(&b, &g).unwrap()).unwrap();
        assert_eq!(sum.to_be(), Soft::mul(&p256::scalar_add(&a, &b), &g).unwrap().to_be());
    }
}

/// The map's exceptional input (0) and random ones all land on the curve.
#[test]
fn sswu_lands_on_the_curve() {
    let mut rng = Rng(7);
    for i in 0..50 {
        let u = if i == 0 { [0; 48] } else { rng.bytes::<48>() };
        assert!(Point::from_be(&p256::sswu(&Fe::from_be48(&u)).to_be()).is_some());
    }
}

/// Lock-step exchanges with an outside implementation: `SAE_PEER` names a program that speaks
/// the line protocol of a small driver around hostapd's sae.c.
#[test]
#[ignore = "needs SAE_PEER"]
fn against_an_outside_peer() {
    use std::io::{BufRead, BufReader, Write};
    let path = std::env::var("SAE_PEER").unwrap();
    let mut child = std::process::Command::new(path)
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    let (mut tx, mut rx) = (child.stdin.take().unwrap(), BufReader::new(child.stdout.take().unwrap()));
    let mut ask = |line: String| {
        writeln!(tx, "{line}").unwrap();
        let mut l = String::new();
        rx.read_line(&mut l).unwrap();
        l.split_whitespace().map(str::to_string).collect::<Vec<_>>()
    };
    let h = |b: &[u8]| b.iter().map(|x| format!("{x:02x}")).collect::<String>();
    let mut rng = Rng(std::process::id() as u64 | 1 << 40);
    for round in 0..500 {
        let method = if round % 2 == 0 { Method::HuntAndPeck } else { Method::HashToElement };
        let h2e = (method == Method::HashToElement) as u8;
        let (own, peer, ssid) = (rng.bytes::<6>(), rng.bytes::<6>(), rng.bytes::<32>());
        let ssid = &ssid[..1 + round % 32];
        let pass: Vec<u8> = (0..8 + round % 56).map(|_| 33 + (rng.next() % 94) as u8).collect();
        let wrong = round % 10 == 9;
        let theirs = if wrong { b"something else".to_vec() } else { pass.clone() };
        let p = pwe(method, ssid, &pass, &own, &peer);
        let mut sae = Sae::new::<Soft>(method, &p, &rng.bytes(), &rng.bytes()).unwrap();
        let c = ask(format!("new {h2e} {} {} {} {}", h(ssid), h(&theirs), h(&peer), h(&own)));
        assert_eq!(c[0], "commit");
        let ours = frame(&mut sae);
        let head = [3, 0, 1, 0, if h2e == 1 { 126 } else { 0 }, 0];
        assert_eq!(sae.on_auth::<Soft>(&[&head[..], &hex(&[&c[1]])].concat()), Event::Send);
        let f = ask(format!("commit {}", h(&ours[6..])));
        assert_eq!(f[0], "confirm");
        let ours = frame(&mut sae);
        let verdict = ask(format!("confirm {}", h(&ours[6..])));
        let e = sae.on_auth::<Soft>(&[&[3, 0, 2, 0, 0, 0][..], &hex(&[&f[1]])].concat());
        if wrong {
            assert_eq!((verdict[0].as_str(), e), ("reject", Event::WrongPassword));
        } else {
            assert_eq!(e, Event::Accepted);
            assert_eq!(verdict, ["accept".to_string(), h(sae.pmk()), h(sae.pmkid())]);
        }
    }
    println!("500 exchanges");
}
