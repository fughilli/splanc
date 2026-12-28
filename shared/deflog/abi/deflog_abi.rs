//! The deferred-log decoder's C ABI (include/deflog_abi.h), over `splanc_deflog`:
//!
//!   * host cdylib `//shared/deflog:deflog_abi` — Python (tools/logstrings.py, ctypes);
//!   * host staticlib `//shared/deflog:deflog_abi_static` — Go (go/, cgo);
//!   * wasm32 `//shared/deflog:deflog_wasm` (the renderer only: no `decoder` feature) —
//!     the app and agent (web/src/net/logRecords.ts, embedded as web/src/gen/deflog_wasm.ts).
//!
//! Handles are opaque pointers the caller frees. Byte outputs point into a handle and stay
//! valid until the next call that changes it. Nothing here panics across the boundary on
//! any input (null handles are the caller's bug).
#![allow(clippy::missing_safety_doc)]

use std::boxed::Box;
use std::collections::BTreeMap;
use std::vec::Vec;

use splanc_deflog::printf::{render, Error, Image, Sink, Strings};
use splanc_deflog::{crc32, crc8};

unsafe fn slice<'a>(p: *const u8, n: usize) -> &'a [u8] {
    if p.is_null() || n == 0 {
        &[]
    } else {
        std::slice::from_raw_parts(p, n)
    }
}

// -- memory (wasm: the host copies bytes in and out through these) -------------------------

/// `n` bytes the caller may write (free with deflog_free).
#[no_mangle]
pub extern "C" fn deflog_alloc(n: usize) -> *mut u8 {
    let mut v = std::vec![0u8; n.max(1)];
    let p = v.as_mut_ptr();
    std::mem::forget(v);
    p
}

#[no_mangle]
pub unsafe extern "C" fn deflog_free(p: *mut u8, n: usize) {
    if !p.is_null() {
        drop(Vec::from_raw_parts(p, n.max(1), n.max(1)));
    }
}

// -- checks -----------------------------------------------------------------------------------

#[no_mangle]
pub unsafe extern "C" fn deflog_crc8(p: *const u8, n: usize) -> u8 {
    crc8(slice(p, n))
}

#[no_mangle]
pub unsafe extern "C" fn deflog_crc32(p: *const u8, n: usize, crc: u32) -> u32 {
    crc32(slice(p, n), crc)
}

// -- the renderer -----------------------------------------------------------------------------

/// The strings to render with (a whole image and/or strings by offset) and the last result.
pub struct Renderer {
    image: Vec<u8>,
    strings: BTreeMap<u64, Vec<u8>>,
    text: Vec<u8>,
    t_ms: u64,
    missing: u64,
}

struct Both<'a>(&'a Renderer);

impl Strings for Both<'_> {
    fn string(&self, off: u64) -> Option<&[u8]> {
        if let Some(s) = self.0.strings.get(&off) {
            return Some(s);
        }
        Image(&self.0.image).at(off)
    }
}

/// The most text one record renders to.
const MAX_TEXT: usize = 64 * 1024;

struct Capped<'a>(&'a mut Vec<u8>);

impl Sink for Capped<'_> {
    fn put(&mut self, b: &[u8]) {
        let k = b.len().min(MAX_TEXT.saturating_sub(self.0.len()));
        self.0.extend_from_slice(&b[..k]);
    }
    fn pad(&mut self, c: u8, n: usize) {
        let k = n.min(MAX_TEXT.saturating_sub(self.0.len()));
        self.0.resize(self.0.len() + k, c);
    }
}

pub const DEFLOG_OK: i32 = 0;
pub const DEFLOG_MISSING: i32 = 1;
pub const DEFLOG_BAD_RECORD: i32 = 2;
pub const DEFLOG_TRUNCATED: i32 = 3;
pub const DEFLOG_BAD_CONV: i32 = 4;

#[no_mangle]
pub extern "C" fn deflog_renderer_new() -> *mut Renderer {
    Box::into_raw(Box::new(Renderer { image: Vec::new(), strings: BTreeMap::new(), text: Vec::new(), t_ms: 0, missing: 0 }))
}

#[no_mangle]
pub unsafe extern "C" fn deflog_renderer_free(r: *mut Renderer) {
    if !r.is_null() {
        drop(Box::from_raw(r));
    }
}

/// Forget every string (the image too).
#[no_mangle]
pub unsafe extern "C" fn deflog_renderer_clear(r: *mut Renderer) {
    let r = &mut *r;
    r.image.clear();
    r.strings.clear();
}

/// The whole read-only data image (copied): a string is the bytes from its offset to a NUL.
#[no_mangle]
pub unsafe extern "C" fn deflog_renderer_image(r: *mut Renderer, data: *const u8, n: usize) {
    (*r).image = slice(data, n).to_vec();
}

/// One string by offset (copied; its bytes, without a NUL). Wins over the image.
#[no_mangle]
pub unsafe extern "C" fn deflog_renderer_put(r: *mut Renderer, off: u64, s: *const u8, n: usize) {
    (*r).strings.insert(off, slice(s, n).to_vec());
}

/// Render one record (rec[0] == n): DEFLOG_OK, or why not (DEFLOG_MISSING: the string at
/// deflog_renderer_missing() is unknown). The text so far is in deflog_renderer_text().
#[no_mangle]
pub unsafe extern "C" fn deflog_renderer_render(r: *mut Renderer, rec: *const u8, n: usize) -> i32 {
    let r = &mut *r;
    let mut text = std::mem::take(&mut r.text);
    text.clear();
    let res = render(slice(rec, n), &Both(r), &mut Capped(&mut text), false);
    r.text = text;
    match res {
        Ok(t) => {
            r.t_ms = t;
            DEFLOG_OK
        }
        Err(Error::Missing(off)) => {
            r.missing = off;
            DEFLOG_MISSING
        }
        Err(Error::BadRecord) => DEFLOG_BAD_RECORD,
        Err(Error::Truncated) => DEFLOG_TRUNCATED,
        Err(Error::BadConv) => DEFLOG_BAD_CONV,
    }
}

#[no_mangle]
pub unsafe extern "C" fn deflog_renderer_text(r: *const Renderer, n: *mut usize) -> *const u8 {
    *n = (*r).text.len();
    (*r).text.as_ptr()
}

#[no_mangle]
pub unsafe extern "C" fn deflog_renderer_t_ms(r: *const Renderer) -> u64 {
    (*r).t_ms
}

#[no_mangle]
pub unsafe extern "C" fn deflog_renderer_missing(r: *const Renderer) -> u64 {
    (*r).missing
}

#[cfg(feature = "decoder")]
pub use host::*;

#[cfg(feature = "decoder")]
mod host {
    use super::slice;
    use std::boxed::Box;
    use std::ffi::{c_char, CStr};
    use std::path::PathBuf;
    use std::string::String;
    use std::vec::Vec;

    use splanc_deflog::decoder::{Decoder, Options, Request, Stat};
    use splanc_deflog::table::{Table, TableError};
    use splanc_deflog::BuildId;

    // -- bytes ------------------------------------------------------------------------------

    pub struct Bytes(Vec<u8>);

    #[no_mangle]
    pub unsafe extern "C" fn deflog_bytes(b: *const Bytes, n: *mut usize) -> *const u8 {
        *n = (*b).0.len();
        (*b).0.as_ptr()
    }

    #[no_mangle]
    pub unsafe extern "C" fn deflog_bytes_free(b: *mut Bytes) {
        if !b.is_null() {
            drop(Box::from_raw(b));
        }
    }

    // -- tables -----------------------------------------------------------------------------

    pub const DEFLOG_TABLE_NOT_A_TABLE: i32 = 1;
    pub const DEFLOG_TABLE_BAD_ELF: i32 = 2;
    pub const DEFLOG_TABLE_NO_RODATA: i32 = 3;
    pub const DEFLOG_TABLE_CORRUPT: i32 = 4;

    /// An ELF's or a `.logstrings` file's bytes: 0 and its build id (12 bytes) and data
    /// (*data, free with deflog_bytes_free), or why not.
    #[no_mangle]
    pub unsafe extern "C" fn deflog_table_parse(file: *const u8, n: usize, build: *mut u8, data: *mut *mut Bytes) -> i32 {
        match Table::parse(slice(file, n)) {
            Ok(t) => {
                std::ptr::copy_nonoverlapping(t.build.to_bytes().as_ptr(), build, 12);
                *data = Box::into_raw(Box::new(Bytes(t.data)));
                0
            }
            Err(TableError::NotATable) => DEFLOG_TABLE_NOT_A_TABLE,
            Err(TableError::BadElf) => DEFLOG_TABLE_BAD_ELF,
            Err(TableError::NoRodata) => DEFLOG_TABLE_NO_RODATA,
            Err(TableError::Corrupt) => DEFLOG_TABLE_CORRUPT,
        }
    }

    /// The `.logstrings` file of read-only data `data` with build id `build` (12 bytes).
    #[no_mangle]
    pub unsafe extern "C" fn deflog_table_file(build: *const u8, data: *const u8, n: usize) -> *mut Bytes {
        let b = BuildId::from_bytes(slice(build, 12)).unwrap_or_default();
        Box::into_raw(Box::new(Bytes(Table { build: b, data: slice(data, n).to_vec() }.to_file())))
    }

    // -- the stream decoder -----------------------------------------------------------------

    pub struct Dec {
        d: Decoder,
        text: String,
        req: Vec<u64>,
    }

    /// A decoder. `ask`: hold records and ask the board for strings no table has;
    /// `ask_build`: ask `LOG ID` first while the build is unknown. `cache_dir` (nullable,
    /// UTF-8): keep the board's answers there per build.
    #[no_mangle]
    pub unsafe extern "C" fn deflog_decoder_new(ask: i32, ask_build: i32, retry_s: f64, give_up_s: f64, cache_dir: *const c_char) -> *mut Dec {
        let cache_dir = if cache_dir.is_null() {
            None
        } else {
            CStr::from_ptr(cache_dir).to_str().ok().filter(|s| !s.is_empty()).map(PathBuf::from)
        };
        let opts = Options { ask: ask != 0, ask_build: ask_build != 0, retry_s, give_up_s, cache_dir };
        Box::into_raw(Box::new(Dec { d: Decoder::new(opts), text: String::new(), req: Vec::new() }))
    }

    #[no_mangle]
    pub unsafe extern "C" fn deflog_decoder_free(d: *mut Dec) {
        if !d.is_null() {
            drop(Box::from_raw(d));
        }
    }

    /// Turn asking the board on or off (as deflog_decoder_new's `ask`, `ask_build`).
    #[no_mangle]
    pub unsafe extern "C" fn deflog_decoder_set_ask(d: *mut Dec, ask: i32, ask_build: i32) {
        (*d).d.set_ask(ask != 0, ask_build != 0);
    }

    /// A string table (copied): build id (12 bytes) and the read-only data.
    #[no_mangle]
    pub unsafe extern "C" fn deflog_decoder_add_table(d: *mut Dec, build: *const u8, data: *const u8, n: usize) {
        if let Some(b) = BuildId::from_bytes(slice(build, 12)) {
            (*d).d.add_table(b, slice(data, n).to_vec());
        }
    }

    #[no_mangle]
    pub unsafe extern "C" fn deflog_decoder_feed(d: *mut Dec, p: *const u8, n: usize, now: f64) {
        (*d).d.feed(slice(p, n), now);
    }

    #[no_mangle]
    pub unsafe extern "C" fn deflog_decoder_poll(d: *mut Dec, now: f64) {
        (*d).d.poll(now);
    }

    #[no_mangle]
    pub unsafe extern "C" fn deflog_decoder_give_up(d: *mut Dec) {
        (*d).d.give_up();
    }

    #[no_mangle]
    pub unsafe extern "C" fn deflog_decoder_port_lost(d: *mut Dec, now: f64) {
        (*d).d.port_lost(now);
    }

    #[no_mangle]
    pub unsafe extern "C" fn deflog_decoder_save_cache(d: *mut Dec) {
        (*d).d.save_cache();
    }

    /// The next piece of text (UTF-8) into *p/*n and its arrival time: 1, or 0 when none.
    #[no_mangle]
    pub unsafe extern "C" fn deflog_decoder_next_text(d: *mut Dec, t: *mut f64, p: *mut *const u8, n: *mut usize) -> i32 {
        let d = &mut *d;
        match d.d.next_text() {
            Some((at, s)) => {
                d.text = s;
                *t = at;
                *p = d.text.as_ptr();
                *n = d.text.len();
                1
            }
            None => 0,
        }
    }

    /// The next request: -1 none, 0 `LOG ID`, 1 `LOGSTR` with the offsets in *offs/*n.
    #[no_mangle]
    pub unsafe extern "C" fn deflog_decoder_next_request(d: *mut Dec, offs: *mut *const u64, n: *mut usize) -> i32 {
        let d = &mut *d;
        match d.d.next_request() {
            None => -1,
            Some(Request::Build) => 0,
            Some(Request::Strings(v)) => {
                d.req = v;
                *offs = d.req.as_ptr();
                *n = d.req.len();
                1
            }
        }
    }

    /// 0 bad frames, 1 records, 2 records shown undecoded, 3 items held, 4 frame bytes
    /// pending, 5 offsets asked.
    #[no_mangle]
    pub unsafe extern "C" fn deflog_decoder_stat(d: *const Dec, which: u32) -> u64 {
        let s = match which {
            0 => Stat::BadFrames,
            1 => Stat::Records,
            2 => Stat::GaveUp,
            3 => Stat::Held,
            4 => Stat::Pending,
            _ => Stat::Asked,
        };
        (*d).d.stat(s)
    }

    /// The build in use into out (12 bytes): 1, or 0 when none.
    #[no_mangle]
    pub unsafe extern "C" fn deflog_decoder_build(d: *const Dec, out: *mut u8) -> i32 {
        match (*d).d.build() {
            Some(b) => {
                std::ptr::copy_nonoverlapping(b.to_bytes().as_ptr(), out, 12);
                1
            }
            None => 0,
        }
    }

    /// The i-th held item (oldest first) into *t/*p/*n: -1 none, 0 text, 1 a record.
    #[no_mangle]
    pub unsafe extern "C" fn deflog_decoder_held(d: *const Dec, i: usize, t: *mut f64, p: *mut *const u8, n: *mut usize) -> i32 {
        match (*d).d.held(i) {
            None => -1,
            Some((at, rec, b)) => {
                *t = at;
                *p = b.as_ptr();
                *n = b.len();
                rec as i32
            }
        }
    }

    /// The bytes of a frame still being received.
    #[no_mangle]
    pub unsafe extern "C" fn deflog_decoder_pending(d: *const Dec, n: *mut usize) -> *const u8 {
        let p = (*d).d.pending();
        *n = p.len();
        p.as_ptr()
    }

    /// A string some reader got from the board for `build` (a cache): `known` 0 for `?`.
    #[no_mangle]
    pub unsafe extern "C" fn deflog_decoder_put_string(d: *mut Dec, build: *const u8, off: u64, s: *const u8, n: usize, known: i32) {
        if let Some(b) = BuildId::from_bytes(slice(build, 12)) {
            (*d).d.put_string(b, off, if known != 0 { Some(slice(s, n).to_vec()) } else { None });
        }
    }
}

/// The device renderer's C entry (firmware/player_app/deflog.h `lm_deflog::render`), here
/// too so host C++ (deflog_test.cc) links the same code the firmware runs.
#[cfg(feature = "decoder")]
#[no_mangle]
pub unsafe extern "C" fn lm_deflog_render(
    rec: *const u8,
    n: usize,
    lk: splanc_deflog::printf::CLookup,
    ctx: *mut core::ffi::c_void,
    out: *mut u8,
    cap: usize,
) -> usize {
    splanc_deflog::printf::render_c(rec, n, lk, ctx, out, cap)
}
