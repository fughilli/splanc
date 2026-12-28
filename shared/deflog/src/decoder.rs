//! The serial console decoder: bytes from a console in, text out. Frames are decoded,
//! everything else passes through as text, in order.
//!
//! Strings come from string tables ([`Decoder::add_table`]; the one matching the board's
//! `[log] build=<base>:<size>:<crc>` line is used, or the only one given from the first
//! record) or from the board itself: with [`Options::ask`], a record whose strings no table
//! has is held (with everything after it, in order) and the decoder asks for them
//! ([`Request`]: `LOG ID` first when the build is unknown and [`Options::ask_build`], then
//! `LOGSTR <off>...`, batched); the board's `[logstr] <off> <hex>` (or `?`) answers come
//! back on the console and let the records go.
//!
//! A reader that owns a live port also calls [`Decoder::poll`] while the port is quiet: a
//! frame start whose frame never completes becomes text, an unfinished UTF-8 character
//! goes out, an unanswered question is asked again after [`Options::retry_s`] and after
//! [`Options::give_up_s`] the held records are shown undecoded (`<?fmt @off rec=<hex>>`).
//! [`Decoder::port_lost`] flushes what's held and forgets the build (the next records may
//! come from another image). Every piece of text carries the time its bytes arrived.
//!
//! With [`Options::cache_dir`], the board's answers are kept per build in
//! `logstrings-<base>-<size>-<crc>.json` (`{"<off>": "<hex>"}`), so the next reader of the
//! same image asks nothing.

use std::collections::{HashMap, HashSet, VecDeque};
use std::path::PathBuf;
use std::string::String;
use std::vec::Vec;

use crate::crc::BuildId;
use crate::frame::{scan, Scan};
use crate::printf::{render, Error, Image, Sink, Strings};
use crate::wire::{fmt_offset, head, KIND_TEXT};

/// Most offsets per `LOGSTR` line: the firmware's console line buffer is 128 bytes and it
/// reads at most 16 offsets per line (serial_log.h log_console).
pub const LOGSTR_MAX: usize = 12;
/// A frame start whose frame doesn't complete within this (seconds, quiet) is text.
pub const STALE_FRAME_S: f64 = 0.5;
pub const RETRY_S: f64 = 1.0;
pub const GIVE_UP_S: f64 = 4.0;
/// The most text one record renders to (a corrupt width can't ask for gigabytes).
pub const MAX_RENDERED: usize = 64 * 1024;
/// The partial line kept for build / LOGSTR detection.
const LINE_MAX: usize = 4096;

#[derive(Clone, Debug)]
pub struct Options {
    /// Ask the board for strings (a live port): hold records until answered.
    pub ask: bool,
    /// With `ask`: ask the build (`LOG ID`) before any string when it isn't known yet.
    pub ask_build: bool,
    pub retry_s: f64,
    pub give_up_s: f64,
    pub cache_dir: Option<PathBuf>,
}

impl Default for Options {
    fn default() -> Self {
        Options { ask: false, ask_build: false, retry_s: RETRY_S, give_up_s: GIVE_UP_S, cache_dir: None }
    }
}

/// What the decoder wants sent to the board.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Request {
    /// `LOG ID`: the board prints its build line.
    Build,
    /// `LOGSTR <off>...`
    Strings(Vec<u64>),
}

impl Request {
    /// The console line (without the newline).
    pub fn line(&self) -> String {
        match self {
            Request::Build => "LOG ID".into(),
            Request::Strings(o) => {
                let mut s = String::from("LOGSTR");
                for x in o {
                    s.push(' ');
                    s.push_str(&std::format!("{x}"));
                }
                s
            }
        }
    }
}

/// Decoder counters ([`Decoder::stat`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum Stat {
    BadFrames = 0,
    Records = 1,
    GaveUp = 2,
    Held = 3,
    Pending = 4,
    Asked = 5,
}

/// A table's strings: the whole image, or what the board answered (None: it said `?`).
struct TableState {
    data: Option<Vec<u8>>,
    extra: HashMap<u64, Option<Vec<u8>>>,
}

enum Lookup<'a> {
    Image(&'a [u8]),
    Answers(&'a HashMap<u64, Option<Vec<u8>>>),
    None,
}

impl Strings for Lookup<'_> {
    fn string(&self, off: u64) -> Option<&[u8]> {
        match self {
            Lookup::Image(d) => Image(d).at(off),
            Lookup::Answers(m) => m.get(&off)?.as_deref(),
            Lookup::None => None,
        }
    }
}

struct VecSink<'a>(&'a mut Vec<u8>);

impl Sink for VecSink<'_> {
    fn put(&mut self, b: &[u8]) {
        let k = b.len().min(MAX_RENDERED.saturating_sub(self.0.len()));
        self.0.extend_from_slice(&b[..k]);
    }
    fn pad(&mut self, c: u8, n: usize) {
        let k = n.min(MAX_RENDERED.saturating_sub(self.0.len()));
        self.0.resize(self.0.len() + k, c);
    }
}

enum Item {
    Text(String),
    Rec(Vec<u8>),
}

pub struct Decoder {
    opts: Options,
    tables: HashMap<BuildId, TableState>,
    table: Option<BuildId>,
    /// Bytes not yet decoded: a frame being received.
    buf: Vec<u8>,
    buf_t: f64,
    buf_n: usize,
    held: VecDeque<(f64, Item)>,
    asked: HashSet<u64>,
    /// Offsets not to wait for again (the board said `?`, or never answered).
    given_up: HashSet<u64>,
    line: Vec<u8>,
    utf8: Vec<u8>,
    now: f64,
    id_sent: bool,
    blocked_since: Option<f64>,
    retries: u32,
    pub bad_frames: u64,
    pub records: u64,
    pub gave_up: u64,
    out: VecDeque<(f64, String)>,
    requests: VecDeque<Request>,
    loaded: HashSet<BuildId>,
    saved_n: HashMap<BuildId, usize>,
    single: bool,
}

/// Bytes as text, invalid UTF-8 replaced (U+FFFD per maximal invalid subpart).
fn lossy(b: &[u8]) -> String {
    String::from_utf8_lossy(b).into_owned()
}

fn hex(b: &[u8]) -> String {
    let mut s = String::with_capacity(2 * b.len());
    for x in b {
        s.push_str(&std::format!("{x:02x}"));
    }
    s
}

fn unhex(s: &[u8]) -> Option<Vec<u8>> {
    if s.len() % 2 != 0 {
        return None;
    }
    let d = |c: u8| match c {
        b'0'..=b'9' => Some(c - b'0'),
        b'a'..=b'f' => Some(c - b'a' + 10),
        b'A'..=b'F' => Some(c - b'A' + 10),
        _ => None,
    };
    s.chunks(2).map(|p| Some(d(p[0])? << 4 | d(p[1])?)).collect()
}

/// `[log] build=<base>:<size>:<crc>` anywhere in a line.
fn build_line(line: &[u8]) -> Option<BuildId> {
    const K: &[u8] = b"[log] build=";
    let mut at = 0;
    while let Some(i) = find(&line[at..], K) {
        if let Some((b, _)) = BuildId::parse_prefix(&line[at + i + K.len()..]) {
            return Some(b);
        }
        at += i + 1;
    }
    None
}

/// `[logstr] <off> <hex>|?` ending a line (trailing whitespace allowed): the offset and
/// the string (None for `?`).
fn logstr_line(line: &[u8]) -> Option<(u64, Option<Vec<u8>>)> {
    const K: &[u8] = b"[logstr] ";
    let mut at = 0;
    while let Some(i) = find(&line[at..], K) {
        let s = &line[at + i + K.len()..];
        at += i + 1;
        let nd = s.iter().take_while(|c| c.is_ascii_digit()).count();
        if nd == 0 || s.get(nd) != Some(&b' ') {
            continue;
        }
        let Ok(off) = std::str::from_utf8(&s[..nd]).unwrap_or("x").parse::<u64>() else { continue };
        let rest = &s[nd + 1..];
        let end = rest.len() - rest.iter().rev().take_while(|c| c.is_ascii_whitespace()).count();
        let v = &rest[..end];
        if v == b"?" {
            return Some((off, None));
        }
        if v.iter().all(|c| matches!(c, b'0'..=b'9' | b'a'..=b'f')) {
            if let Some(b) = unhex(v) {
                return Some((off, Some(b)));
            }
        }
    }
    None
}

fn find(h: &[u8], n: &[u8]) -> Option<usize> {
    h.windows(n.len()).position(|w| w == n)
}

impl Decoder {
    pub fn new(opts: Options) -> Decoder {
        Decoder {
            opts,
            tables: HashMap::new(),
            table: None,
            buf: Vec::new(),
            buf_t: 0.0,
            buf_n: 0,
            held: VecDeque::new(),
            asked: HashSet::new(),
            given_up: HashSet::new(),
            line: Vec::new(),
            utf8: Vec::new(),
            now: 0.0,
            id_sent: false,
            blocked_since: None,
            retries: 0,
            bad_frames: 0,
            records: 0,
            gave_up: 0,
            out: VecDeque::new(),
            requests: VecDeque::new(),
            loaded: HashSet::new(),
            saved_n: HashMap::new(),
            single: false,
        }
    }

    /// A string table. While exactly one is given it is used from the first record (a
    /// capture that starts mid-run has no build line yet); a build line naming another
    /// image switches away from it.
    pub fn add_table(&mut self, build: BuildId, data: Vec<u8>) {
        self.tables.insert(build, TableState { data: Some(data), extra: HashMap::new() });
        if self.tables.len() == 1 {
            self.table = Some(build);
            self.single = true;
        } else if self.single {
            self.table = None;
            self.single = false;
        }
    }

    /// Turn asking the board on or off (`ask`, `ask_build` as in [`Options`]).
    pub fn set_ask(&mut self, ask: bool, ask_build: bool) {
        self.opts.ask = ask;
        self.opts.ask_build = ask_build;
    }

    /// The build whose strings are in use.
    pub fn build(&self) -> Option<BuildId> {
        self.table
    }

    /// A string the board told some other reader (a cache): None for `?`.
    pub fn put_string(&mut self, build: BuildId, off: u64, s: Option<Vec<u8>>) {
        let t = self.tables.entry(build).or_insert_with(|| TableState { data: None, extra: HashMap::new() });
        t.extra.entry(off).or_insert(s);
    }

    /// The strings the board answered for `build` (not `?`, not empty), by offset.
    pub fn answered(&self, build: BuildId) -> Vec<(u64, Vec<u8>)> {
        let mut v: Vec<(u64, Vec<u8>)> = self
            .tables
            .get(&build)
            .map(|t| t.extra.iter().filter_map(|(k, v)| Some((*k, v.clone().filter(|v| !v.is_empty())?))).collect())
            .unwrap_or_default();
        v.sort();
        v
    }

    pub fn stat(&self, s: Stat) -> u64 {
        match s {
            Stat::BadFrames => self.bad_frames,
            Stat::Records => self.records,
            Stat::GaveUp => self.gave_up,
            Stat::Held => self.held.len() as u64,
            Stat::Pending => self.buf.len() as u64,
            Stat::Asked => self.asked.len() as u64,
        }
    }

    /// The i-th item held for a string answer (oldest first): its arrival time and a
    /// record's bytes (`true`) or text.
    pub fn held(&self, i: usize) -> Option<(f64, bool, &[u8])> {
        let (t, item) = self.held.get(i)?;
        Some(match item {
            Item::Text(s) => (*t, false, s.as_bytes()),
            Item::Rec(r) => (*t, true, r.as_slice()),
        })
    }

    /// The bytes of a frame still being received.
    pub fn pending(&self) -> &[u8] {
        &self.buf
    }

    /// The next piece of text and the time its bytes arrived.
    pub fn next_text(&mut self) -> Option<(f64, String)> {
        self.out.pop_front()
    }

    /// The next thing to send the board.
    pub fn next_request(&mut self) -> Option<Request> {
        self.requests.pop_front()
    }

    /// Bytes from the console, arrived at `now` (seconds; any clock, 0 when it doesn't
    /// matter).
    pub fn feed(&mut self, data: &[u8], now: f64) {
        self.now = now;
        self.buf.extend_from_slice(data);
        self.drain();
        if self.buf.len() != self.buf_n {
            self.buf_n = self.buf.len();
            self.buf_t = now;
        }
    }

    fn drain(&mut self) {
        while !self.buf.is_empty() {
            match scan(&self.buf) {
                Scan::Text(n) => {
                    let t: Vec<u8> = self.buf.drain(..n).collect();
                    self.plain(&t);
                }
                Scan::Partial => return,
                Scan::Bad => {
                    // Not a frame (or one another writer split): the byte is text.
                    self.bad_frames += 1;
                    self.buf.remove(0);
                    self.plain(b"\x02");
                }
                Scan::Frame(n) => {
                    let rec: Vec<u8> = self.buf[1..n - 1].to_vec();
                    self.buf.drain(..n);
                    self.record(rec);
                }
            }
        }
    }

    /// Plain console text: lines watched, a character split across reads put together.
    fn plain(&mut self, raw: &[u8]) {
        self.lines(raw);
        self.utf8.extend_from_slice(raw);
        let mut s = String::new();
        loop {
            match std::str::from_utf8(&self.utf8) {
                Ok(v) => {
                    s.push_str(v);
                    self.utf8.clear();
                    break;
                }
                Err(e) => {
                    let ok = e.valid_up_to();
                    s.push_str(std::str::from_utf8(&self.utf8[..ok]).unwrap_or(""));
                    match e.error_len() {
                        Some(bad) => {
                            s.push('\u{FFFD}');
                            self.utf8.drain(..ok + bad);
                        }
                        None => {
                            self.utf8.drain(..ok); // an unfinished character: wait
                            break;
                        }
                    }
                }
            }
        }
        self.emit(s);
    }

    /// The build line and LOGSTR answers, which may come in pieces: whole lines.
    fn lines(&mut self, raw: &[u8]) {
        self.line.extend_from_slice(raw);
        while let Some(i) = self.line.iter().position(|&c| c == b'\n') {
            let line: Vec<u8> = self.line.drain(..=i).collect();
            let line = &line[..i];
            if let Some(b) = build_line(line) {
                self.use_build(b);
            }
            if let Some((off, s)) = logstr_line(line) {
                if let Some(t) = self.table.and_then(|b| self.tables.get_mut(&b)) {
                    if t.data.is_none() {
                        if s.is_none() {
                            self.given_up.insert(off);
                        }
                        t.extra.insert(off, s);
                    }
                }
            }
        }
        if self.line.len() > LINE_MAX {
            let cut = self.line.len() - LINE_MAX;
            self.line.drain(..cut);
        }
    }

    fn use_build(&mut self, b: BuildId) {
        self.tables.entry(b).or_insert_with(|| TableState { data: None, extra: HashMap::new() });
        self.table = Some(b);
        self.load_cache(b);
    }

    fn record(&mut self, rec: Vec<u8>) {
        self.records += 1;
        if rec[1] == KIND_TEXT {
            if let Some(h) = head(&rec) {
                let body = &rec[h.body..];
                self.lines(body);
                self.emit(lossy(body));
                return;
            }
        }
        self.held.push_back((self.now, Item::Rec(rec)));
        self.flush();
    }

    /// Text in order: after any records held before it (an answer it carried may let them
    /// go now).
    fn emit(&mut self, s: String) {
        if s.is_empty() {
            return;
        }
        self.held.push_back((self.now, Item::Text(s)));
        self.flush();
    }

    fn lookup(&self) -> Lookup<'_> {
        match self.table.and_then(|b| self.tables.get(&b)) {
            Some(TableState { data: Some(d), .. }) => Lookup::Image(d),
            Some(t) => Lookup::Answers(&t.extra),
            None => Lookup::None,
        }
    }

    fn has_image(&self) -> bool {
        matches!(self.table.and_then(|b| self.tables.get(&b)), Some(TableState { data: Some(_), .. }))
    }

    /// Render a record: its text, or the offset it lacks / None when it can't render.
    fn render_one(&self, rec: &[u8]) -> Result<String, Option<u64>> {
        let mut v = Vec::new();
        match render(rec, &self.lookup(), &mut VecSink(&mut v), false) {
            Ok(_) => Ok(lossy(&v)),
            Err(Error::Missing(off)) => Err(Some(off)),
            Err(_) => Err(None),
        }
    }

    fn undecoded(rec: &[u8], off: Option<u64>) -> String {
        match off {
            Some(o) => std::format!("<?fmt @{o:#x} rec={}>\n", hex(rec)),
            None => std::format!("<?fmt rec={}>\n", hex(rec)),
        }
    }

    fn flush(&mut self) {
        while let Some((t, item)) = self.held.front() {
            let t = *t;
            let text = match item {
                Item::Text(s) => s.clone(),
                Item::Rec(rec) => match self.render_one(rec) {
                    Ok(s) => s,
                    Err(Some(off)) => {
                        if self.opts.ask && !self.given_up.contains(&off) && !self.has_image() {
                            self.ask(off);
                            return;
                        }
                        self.gave_up += 1;
                        Self::undecoded(rec, Some(off))
                    }
                    Err(None) => {
                        self.gave_up += 1;
                        Self::undecoded(rec, None)
                    }
                },
            };
            self.held.pop_front();
            self.blocked_since = None;
            self.retries = 0;
            self.out.push_back((t, text));
        }
    }

    fn ask(&mut self, off: u64) {
        if self.blocked_since.is_none() {
            self.blocked_since = Some(self.now);
        }
        if self.asked.contains(&off) {
            return;
        }
        let mut offs = std::vec![off];
        let lk = self.lookup();
        for (_, item) in &self.held {
            if let Item::Rec(rec) = item {
                if let Some(o) = fmt_offset(rec) {
                    if !offs.contains(&o) && !self.asked.contains(&o) && !self.given_up.contains(&o) && lk.string(o).is_none() {
                        offs.push(o);
                    }
                }
            }
        }
        offs.truncate(LOGSTR_MAX);
        if self.table.is_none() && self.opts.ask_build {
            // The build first: answers only count for a known image, and its strings may
            // be cached already. The build line's arrival flushes, which asks again.
            if !self.id_sent {
                self.requests.push_back(Request::Build);
                self.id_sent = true;
            }
            return;
        }
        self.asked.extend(offs.iter().copied());
        self.requests.push_back(Request::Strings(offs));
    }

    /// The port is quiet at `now`: a stale frame start is text, an unfinished character
    /// goes out, questions are asked again or given up on. Saves the string cache.
    pub fn poll(&mut self, now: f64) {
        self.now = now;
        if !self.buf.is_empty() && now - self.buf_t > STALE_FRAME_S {
            let stuck = std::mem::take(&mut self.buf);
            self.bad_frames += 1;
            self.plain(b"\x02");
            self.buf.extend_from_slice(&stuck[1..]);
            self.drain();
            self.buf_n = self.buf.len();
            self.buf_t = now;
        }
        if self.buf.is_empty() && !self.utf8.is_empty() {
            let rest = lossy(&std::mem::take(&mut self.utf8));
            self.emit(rest);
        }
        if let (false, Some(since)) = (self.held.is_empty(), self.blocked_since) {
            let waited = now - since;
            if waited >= self.opts.give_up_s {
                self.give_up();
            } else if waited >= self.opts.retry_s * (self.retries + 1) as f64 {
                self.retries += 1;
                self.asked.clear();
                if self.table.is_none() {
                    self.id_sent = false;
                }
                self.flush();
            }
        }
        self.save_cache();
    }

    /// Stop waiting for the board: every held record goes out as far as it renders.
    pub fn give_up(&mut self) {
        while let Some((t, item)) = self.held.pop_front() {
            let text = match item {
                Item::Text(s) => s,
                Item::Rec(rec) => match self.render_one(&rec) {
                    Ok(s) => s,
                    Err(off) => {
                        if let Some(o) = off {
                            self.given_up.insert(o);
                        }
                        self.gave_up += 1;
                        Self::undecoded(&rec, off)
                    }
                },
            };
            self.out.push_back((t, text));
        }
        self.blocked_since = None;
        self.retries = 0;
    }

    /// The port closed (a reset re-enumerates it): what was held goes out as far as it
    /// renders, a cut-off frame as hex. The next records may come from another image (an
    /// OTA), so the build is asked again. Also the end of a capture.
    pub fn port_lost(&mut self, now: f64) {
        self.now = now;
        self.give_up();
        if !self.buf.is_empty() {
            let s = std::format!("<?partial frame {}>\n", hex(&self.buf));
            self.buf.clear();
            self.buf_n = 0;
            self.out.push_back((now, s));
        }
        if !self.utf8.is_empty() {
            let rest = lossy(&std::mem::take(&mut self.utf8));
            self.out.push_back((now, rest));
        }
        if !self.single {
            self.table = None;
        }
        self.id_sent = false;
        self.asked.clear();
        self.given_up.clear();
        self.save_cache();
    }

    // -- the per-build string cache ---------------------------------------------------------

    fn cache_path(&self, b: BuildId) -> Option<PathBuf> {
        let d = self.opts.cache_dir.as_ref()?;
        Some(d.join(std::format!("logstrings-{:08x}-{}-{:08x}.json", b.base, b.size, b.crc)))
    }

    fn load_cache(&mut self, b: BuildId) {
        let Some(p) = self.cache_path(b) else { return };
        if !self.loaded.insert(b) {
            return;
        }
        if let Ok(raw) = std::fs::read(&p) {
            for (k, v) in parse_cache(&raw) {
                self.put_string(b, k, Some(v));
            }
        }
        let n = self.tables.get(&b).map_or(0, |t| t.extra.len());
        self.saved_n.insert(b, n);
    }

    /// Write the answers of the build in use to the cache (when there are new ones).
    pub fn save_cache(&mut self) {
        let Some(b) = self.table else { return };
        let Some(t) = self.tables.get(&b) else { return };
        if t.data.is_some() {
            return;
        }
        let Some(p) = self.cache_path(b) else { return };
        if self.saved_n.get(&b) == Some(&t.extra.len()) {
            return;
        }
        self.saved_n.insert(b, t.extra.len());
        let mut s = String::from("{");
        for (i, (k, v)) in self.answered(b).iter().enumerate() {
            if i > 0 {
                s.push_str(", ");
            }
            s.push_str(&std::format!("\"{k}\": \"{}\"", hex(v)));
        }
        s.push('}');
        let tmp = p.with_extension(std::format!("json.{}.tmp", std::process::id()));
        if std::fs::write(&tmp, s).is_ok() {
            let _ = std::fs::rename(&tmp, &p);
        }
    }
}

/// `{"<off>": "<hex>", ...}` (what save_cache writes; anything else is skipped).
fn parse_cache(raw: &[u8]) -> Vec<(u64, Vec<u8>)> {
    let mut out = Vec::new();
    let mut i = 0;
    let q = |i: usize| raw[i..].iter().position(|&c| c == b'"').map(|k| i + k);
    while let Some(a) = q(i) {
        let Some(b) = q(a + 1) else { break };
        let Some(c) = q(b + 1) else { break };
        let Some(d) = q(c + 1) else { break };
        let key = std::str::from_utf8(&raw[a + 1..b]).ok().and_then(|k| k.parse::<u64>().ok());
        if let (Some(k), Some(v)) = (key, unhex(&raw[c + 1..d])) {
            out.push((k, v));
        }
        i = d + 1;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lines() {
        assert_eq!(
            build_line(b"x [log] build=421f0020:252740:4dea8d8c (records)"),
            Some(BuildId { base: 0x421f0020, size: 252740, crc: 0x4dea8d8c })
        );
        assert_eq!(logstr_line(b"[logstr] 12 6869\r"), Some((12, Some(b"hi".to_vec()))));
        assert_eq!(logstr_line(b"[logstr] 12 ?"), Some((12, None)));
        assert_eq!(logstr_line(b"[logstr] 12 "), Some((12, Some(Vec::new()))));
        assert_eq!(logstr_line(b"[logstr] 12 68 x"), None);
        assert_eq!(parse_cache(br#"{"12": "6869", "7": "00"}"#), std::vec![(12, b"hi".to_vec()), (7, std::vec![0])]);
    }
}
