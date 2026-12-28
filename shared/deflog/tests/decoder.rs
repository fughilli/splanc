//! The serial Decoder: frames among text, tables, the board's answers, giving up.

use splanc_deflog::decoder::{Decoder, Options, Request};
use splanc_deflog::{crc8, BuildId};

fn uv(mut v: u64, o: &mut Vec<u8>) {
    loop {
        let b = (v & 0x7f) as u8;
        v >>= 7;
        if v == 0 {
            o.push(b);
            return;
        }
        o.push(b | 0x80);
    }
}

/// A fake image: strings after a 256-byte app descriptor.
struct Img {
    data: Vec<u8>,
}

impl Img {
    fn new() -> Img {
        Img { data: vec![0; 256] }
    }
    fn put(&mut self, s: &[u8]) -> u64 {
        if let Some(i) = self.data.windows(s.len() + 1).position(|w| &w[..s.len()] == s && w[s.len()] == 0) {
            if i >= 256 {
                return i as u64;
            }
        }
        let at = self.data.len() as u64;
        self.data.extend_from_slice(s);
        self.data.push(0);
        at
    }
    fn build(&self) -> BuildId {
        BuildId::of(0x4200_0020, &self.data)
    }
    /// A record: args are ("i", v) zigzag, ("u", v), ("S", s) a string by offset.
    fn rec(&mut self, fmt: &[u8], args: &[(&str, i64, &[u8])]) -> Vec<u8> {
        let mut b = vec![0, 0];
        uv(1234, &mut b);
        uv(self.put(fmt), &mut b);
        for (k, v, s) in args {
            match *k {
                "i" => uv(((*v << 1) ^ (*v >> 63)) as u64, &mut b),
                "u" => uv(*v as u64, &mut b),
                _ => uv((self.put(s) << 1) | 1, &mut b),
            }
        }
        b[0] = b.len() as u8;
        b
    }
    fn answer(&self, off: u64) -> Vec<u8> {
        let s = &self.data[off as usize..];
        let s = &s[..s.iter().position(|&c| c == 0).unwrap()];
        let hex: String = s.iter().map(|b| format!("{b:02x}")).collect();
        frame(&text_rec(format!("[logstr] {off} {hex}\n").as_bytes()))
    }
}

fn text_rec(t: &[u8]) -> Vec<u8> {
    let mut b = vec![0, 1, 7];
    b.extend_from_slice(t);
    b[0] = b.len() as u8;
    b
}

fn frame(rec: &[u8]) -> Vec<u8> {
    let mut f = vec![0x02];
    f.extend_from_slice(rec);
    f.push(crc8(rec));
    f
}

fn text(d: &mut Decoder) -> String {
    let mut s = String::new();
    while let Some((_, t)) = d.next_text() {
        s += &t;
    }
    s
}

#[test]
fn frames_text_and_partial_reads_with_one_table() {
    let mut img = Img::new();
    let r1 = img.rec(b"[a] %d\n", &[("i", -3, b"")]);
    let r2 = img.rec(b"[b] %s\n", &[("S", 0, b"ok")]);
    let mut stream = b"ESP-ROM:esp32c6\r\n".to_vec();
    stream.extend(frame(&r1));
    stream.extend_from_slice(b"plain \xc3\xa9\n");
    stream.extend(frame(&text_rec(b"[t] hi\n")));
    stream.extend(frame(&r2));
    let mut d = Decoder::new(Options::default());
    d.add_table(img.build(), img.data.clone());
    for b in &stream {
        d.feed(std::slice::from_ref(b), 0.0);
    }
    assert_eq!(text(&mut d), "ESP-ROM:esp32c6\r\n[a] -3\nplain é\n[t] hi\n[b] ok\n");
    assert_eq!(d.records, 3);
}

#[test]
fn corrupt_frame_is_text() {
    let mut img = Img::new();
    let mut f = frame(&img.rec(b"[a] %d\n", &[("i", 1, b"")]));
    *f.last_mut().unwrap() ^= 0xff;
    let mut d = Decoder::new(Options::default());
    d.add_table(img.build(), img.data.clone());
    // A byte that looked like a frame start waits for a frame's worth of bytes: the
    // stream that follows lets it go.
    f.extend_from_slice(b"\n");
    f.extend_from_slice(&[b'x'; 300]);
    f.extend_from_slice(b"END\n");
    d.feed(&f, 0.0);
    let out = text(&mut d);
    assert!(out.starts_with('\x02'), "{out:?}");
    assert!(out.ends_with("END\n"));
    assert!(d.bad_frames >= 1);
}

#[test]
fn asks_the_board_and_holds_records_in_order() {
    let mut img = Img::new();
    let rec = img.rec(b"[a] %s=%u\n", &[("S", 0, b"key"), ("u", 9, b"")]);
    let mut d = Decoder::new(Options { ask: true, ask_build: true, ..Options::default() });
    // The build is unknown: LOG ID first.
    d.feed(&frame(&rec), 1.0);
    d.feed(b"after\n", 1.0);
    assert_eq!(text(&mut d), "");
    assert_eq!(d.next_request(), Some(Request::Build));
    let b = img.build();
    d.feed(format!("[log] build={:08x}:{}:{:08x} (records)\n", b.base, b.size, b.crc).as_bytes(), 2.0);
    let Some(Request::Strings(o)) = d.next_request() else { panic!() };
    assert_eq!(o, vec![img.put(b"[a] %s=%u\n")]);
    d.feed(&img.answer(o[0]), 2.5);
    let Some(Request::Strings(o)) = d.next_request() else { panic!() };
    assert_eq!(o, vec![img.put(b"key")]);
    d.feed(&img.answer(o[0]), 3.0);
    let mut got = vec![];
    while let Some(x) = d.next_text() {
        got.push(x);
    }
    let all: String = got.iter().map(|(_, s)| s.as_str()).collect();
    let i = all.find("[a] key=9\n").unwrap();
    assert!(i < all.find("after\n").unwrap(), "{all:?}");
    // Stamped when they arrived, not when the answer came.
    assert!(got.iter().any(|(t, s)| s == "[a] key=9\n" && *t == 1.0), "{got:?}");
}

#[test]
fn unanswered_gives_up_with_the_record_bytes() {
    let mut img = Img::new();
    let rec = img.rec(b"[a] %d\n", &[("i", 5, b"")]);
    let b = img.build();
    let mut d = Decoder::new(Options { ask: true, ask_build: true, ..Options::default() });
    d.feed(format!("[log] build={:08x}:{}:{:08x}\n", b.base, b.size, b.crc).as_bytes(), 0.0);
    d.feed(&frame(&rec), 0.0);
    assert!(matches!(d.next_request(), Some(Request::Strings(_))));
    d.poll(1.5); // re-ask
    assert!(matches!(d.next_request(), Some(Request::Strings(_))));
    d.poll(4.5);
    let out = text(&mut d);
    let hex: String = rec.iter().map(|b| format!("{b:02x}")).collect();
    assert!(out.ends_with(&format!("rec={hex}>\n")), "{out:?}");
    assert_eq!(d.gave_up, 1);
}

#[test]
fn port_lost_shows_a_cut_off_frame() {
    let mut d = Decoder::new(Options { ask: true, ask_build: true, ..Options::default() });
    d.feed(b"x\x02\x09\x00", 0.0);
    d.port_lost(1.0);
    assert_eq!(text(&mut d), "x<?partial frame 020900>\n");
}
