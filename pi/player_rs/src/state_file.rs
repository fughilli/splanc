//! Power-loss-safe state files for the host player (`player_host`): what a
//! fixture keeps in littlefs so it resumes its show after a restart or reboot
//! (firmware/player_app/main.cpp `fs_write_file` / `persist_if_upload`).
//!
//! * Every write goes to a sibling temp file, is fsync'd, then renamed over the
//!   destination (and the directory fsync'd), so a power cut mid-write leaves
//!   either the old file or the new one, never half of one.
//! * Every file carries a small header (magic, length, CRC-32), so a file that
//!   is corrupt anyway (a bad disk, a hand edit) is detected on read, logged and
//!   ignored: the player still starts.
//! * Writes run on the store's own thread, never on the caller's: the callers
//!   hold the effects engine's lock (or the render loop is waiting on it), and an
//!   fsync can take tens of ms (macOS's F_FULLFSYNC). Reads see writes still
//!   queued (the device's `fs_deferred_find`).
//! * [`Store::write_settled`] is the device's coalesced effect-control save
//!   (`queue_fx_sel_save` / `flush_fx_sel_save`): only the latest frame is kept,
//!   and it is written once BOTH it and the live controls ([`Store::note_live`])
//!   have been quiet for [`SETTLE`], so a slider drag writes once, after the
//!   performer lets go.

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

/// File magic: "SPS1" (Splanc Player State, version 1).
const MAGIC: [u8; 4] = *b"SPS1";
const HEADER: usize = 12;

/// The device's `kFxSelSaveQuietMs`.
pub const SETTLE: Duration = Duration::from_millis(1500);

/// Frame `data` with the header (magic | len u32 LE | crc32 u32 LE).
pub fn encode(data: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(HEADER + data.len());
    out.extend_from_slice(&MAGIC);
    out.extend_from_slice(&(data.len() as u32).to_le_bytes());
    out.extend_from_slice(&crc32(data).to_le_bytes());
    out.extend_from_slice(data);
    out
}

/// The payload of an [`encode`]d file, or why it is not one.
pub fn decode(bytes: &[u8]) -> Result<&[u8], &'static str> {
    if bytes.len() < HEADER || bytes[..4] != MAGIC {
        return Err("no state-file header");
    }
    let len = u32::from_le_bytes(bytes[4..8].try_into().unwrap()) as usize;
    let crc = u32::from_le_bytes(bytes[8..12].try_into().unwrap());
    let data = &bytes[HEADER..];
    if data.len() != len {
        return Err("length mismatch (truncated)");
    }
    if crc32(data) != crc {
        return Err("checksum mismatch");
    }
    Ok(data)
}

/// Whether `bytes` start with the header magic (vs. a legacy raw file).
pub fn has_header(bytes: &[u8]) -> bool {
    bytes.len() >= 4 && bytes[..4] == MAGIC
}

/// CRC-32 (IEEE 802.3, reflected), bitwise: state files are at most a map.
pub fn crc32(data: &[u8]) -> u32 {
    let mut c = !0u32;
    for &b in data {
        c ^= u32::from(b);
        for _ in 0..8 {
            c = if c & 1 != 0 { (c >> 1) ^ 0xEDB8_8320 } else { c >> 1 };
        }
    }
    !c
}

/// Write `data` (header added) to `dir/name`: temp file, fsync, rename, fsync
/// the directory.
pub fn write_atomic(dir: &Path, name: &str, data: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    std::fs::create_dir_all(dir)?;
    let path = dir.join(name);
    let tmp = dir.join(format!("{name}.tmp"));
    let res = (|| {
        let mut f = std::fs::File::create(&tmp)?;
        f.write_all(&encode(data))?;
        // Data + metadata out to the disk before the rename can commit (on macOS
        // std's sync_all is F_FULLFSYNC: past the drive's own cache too).
        f.sync_all()?;
        drop(f);
        std::fs::rename(&tmp, &path)
    })();
    if res.is_err() {
        let _ = std::fs::remove_file(&tmp);
        return res;
    }
    // The rename itself durable (Linux needs the directory synced).
    if let Ok(d) = std::fs::File::open(dir) {
        let _ = d.sync_all();
    }
    Ok(())
}

/// Read + verify `dir/name`. Missing: None, silently. Unreadable or corrupt:
/// None, with a log line. `legacy`: a file without the header is accepted as
/// its raw bytes (files written before the header existed).
pub fn read_verified(dir: &Path, name: &str, legacy: bool) -> Option<Vec<u8>> {
    let path = dir.join(name);
    let bytes = match std::fs::read(&path) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return None,
        Err(e) => {
            eprintln!("player_host: ignoring state file {}: unreadable ({e})", path.display());
            return None;
        }
    };
    if legacy && !has_header(&bytes) {
        return Some(bytes);
    }
    match decode(&bytes) {
        Ok(d) => Some(d.to_vec()),
        Err(why) => {
            eprintln!("player_host: ignoring corrupt state file {}: {why}", path.display());
            None
        }
    }
}

/// One queued file operation: write `Some(data)` or remove (`None`).
type Op = Arc<(String, Option<Vec<u8>>)>;

struct Settled {
    name: String,
    data: Vec<u8>,
    at: Instant,
}

#[derive(Default)]
struct Queue {
    ops: VecDeque<Op>,
    busy: Option<Op>,
    settled: Option<Settled>,
    live_at: Option<Instant>,
    flush: bool,
    stop: bool,
}

struct Shared {
    dir: PathBuf,
    settle: Duration,
    legacy: bool,
    q: Mutex<Queue>,
    cv: Condvar,
}

/// A state directory with its writer thread. See the module docs.
pub struct Store {
    shared: Arc<Shared>,
    worker: Option<std::thread::JoinHandle<()>>,
}

impl Store {
    /// The store at `dir` (created on the first write), settling coalesced
    /// saves for [`SETTLE`].
    pub fn open(dir: PathBuf) -> Self {
        Self::with_settle(dir, SETTLE, false)
    }

    /// As [`Store::open`], with a settle time and whether header-less (legacy)
    /// files are read as raw bytes.
    pub fn with_settle(dir: PathBuf, settle: Duration, legacy: bool) -> Self {
        let shared = Arc::new(Shared { dir, settle, legacy, q: Mutex::new(Queue::default()), cv: Condvar::new() });
        let s = shared.clone();
        let worker = std::thread::Builder::new()
            .name("state-store".into())
            .spawn(move || worker(&s))
            .expect("spawn the state store thread");
        Self { shared, worker: Some(worker) }
    }

    pub fn dir(&self) -> &Path {
        &self.shared.dir
    }

    /// `name`'s bytes: a write still queued, else the file (verified).
    pub fn read(&self, name: &str) -> Option<Vec<u8>> {
        {
            let q = self.shared.q.lock().unwrap();
            if let Some(s) = q.settled.as_ref().filter(|s| s.name == name) {
                return Some(s.data.clone());
            }
            if let Some(op) = q.ops.iter().rev().chain(q.busy.iter()).find(|op| op.0 == name) {
                return op.1.clone();
            }
        }
        read_verified(&self.shared.dir, name, self.shared.legacy)
    }

    /// Queue a write of `name`. Supersedes a pending settled save of it.
    pub fn write(&self, name: &str, data: &[u8]) {
        self.push(name, Some(data.to_vec()));
    }

    /// Queue the removal of `name`. Supersedes a pending settled save of it.
    pub fn remove(&self, name: &str) {
        self.push(name, None);
    }

    fn push(&self, name: &str, data: Option<Vec<u8>>) {
        let mut q = self.shared.q.lock().unwrap();
        if q.settled.as_ref().is_some_and(|s| s.name == name) {
            q.settled = None;
        }
        q.ops.push_back(Arc::new((name.to_string(), data)));
        self.shared.cv.notify_all();
    }

    /// The coalesced save: keep only this latest frame for `name`, written once
    /// it and the live controls have been quiet for the settle time.
    pub fn write_settled(&self, name: &str, data: &[u8]) {
        let mut q = self.shared.q.lock().unwrap();
        q.settled = Some(Settled { name: name.to_string(), data: data.to_vec(), at: Instant::now() });
        self.shared.cv.notify_all();
    }

    /// A live-control update arrived (committed or not): hold the settled save.
    pub fn note_live(&self) {
        let mut q = self.shared.q.lock().unwrap();
        q.live_at = Some(Instant::now());
        self.shared.cv.notify_all();
    }

    /// Whether a settled save is still waiting.
    pub fn settle_pending(&self) -> bool {
        self.shared.q.lock().unwrap().settled.is_some()
    }

    /// Write everything queued now (the settled save too), and wait for it.
    pub fn flush(&self) {
        let mut q = self.shared.q.lock().unwrap();
        q.flush = true;
        self.shared.cv.notify_all();
        while q.flush || !q.ops.is_empty() || q.busy.is_some() || q.settled.is_some() {
            q = self.shared.cv.wait(q).unwrap();
        }
    }
}

impl Drop for Store {
    /// A clean exit keeps what is still settling (a power cut would not).
    fn drop(&mut self) {
        self.flush();
        self.shared.q.lock().unwrap().stop = true;
        self.shared.cv.notify_all();
        if let Some(w) = self.worker.take() {
            let _ = w.join();
        }
    }
}

fn worker(s: &Shared) {
    let mut q = s.q.lock().unwrap();
    loop {
        let now = Instant::now();
        let op = if let Some(op) = q.ops.pop_front() {
            Some(op)
        } else if let Some(due) = settled_due(&q, s.settle) {
            if q.flush || due <= now {
                let st = q.settled.take().expect("settled");
                Some(Arc::new((st.name, Some(st.data))))
            } else {
                q = s.cv.wait_timeout(q, due - now).unwrap().0;
                continue;
            }
        } else {
            None
        };
        let Some(op) = op else {
            if q.flush {
                q.flush = false;
                s.cv.notify_all();
            }
            if q.stop {
                return;
            }
            q = s.cv.wait(q).unwrap();
            continue;
        };
        q.busy = Some(op.clone());
        drop(q);
        let (name, data) = (&op.0, &op.1);
        let res = match data {
            Some(d) => write_atomic(&s.dir, name, d),
            None => match std::fs::remove_file(s.dir.join(name)) {
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
                r => r,
            },
        };
        if let Err(e) = res {
            let what = if data.is_some() { "saving" } else { "removing" };
            eprintln!("player_host: {what} {} failed: {e}", s.dir.join(name).display());
        }
        q = s.q.lock().unwrap();
        q.busy = None;
        s.cv.notify_all();
    }
}

/// When the settled save may be written (None: there is none).
fn settled_due(q: &Queue, settle: Duration) -> Option<Instant> {
    let st = q.settled.as_ref()?;
    let quiet = q.live_at.map_or(st.at, |l| l.max(st.at));
    Some(quiet + settle)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(tag: &str) -> PathBuf {
        let base = std::env::var_os("TEST_TMPDIR").map_or_else(std::env::temp_dir, PathBuf::from);
        let d = base.join(format!("state_file_{tag}_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        d
    }

    #[test]
    fn crc32_matches_the_standard_check_value() {
        assert_eq!(crc32(b"123456789"), 0xCBF4_3926);
    }

    #[test]
    fn round_trips_and_rejects_corruption() {
        let d = tmp("rt");
        write_atomic(&d, "a.pb", b"hello").unwrap();
        assert_eq!(read_verified(&d, "a.pb", false).as_deref(), Some(&b"hello"[..]));
        assert!(!d.join("a.pb.tmp").exists(), "the temp file is renamed away");
        // A flipped payload byte, a truncation, and a header-less file.
        let mut bytes = std::fs::read(d.join("a.pb")).unwrap();
        bytes[HEADER] ^= 1;
        std::fs::write(d.join("a.pb"), &bytes).unwrap();
        assert_eq!(read_verified(&d, "a.pb", false), None);
        std::fs::write(d.join("b.pb"), &encode(b"hello")[..HEADER + 2]).unwrap();
        assert_eq!(read_verified(&d, "b.pb", false), None);
        std::fs::write(d.join("c.pb"), b"raw").unwrap();
        assert_eq!(read_verified(&d, "c.pb", false), None);
        assert_eq!(read_verified(&d, "c.pb", true).as_deref(), Some(&b"raw"[..]), "legacy raw file");
        assert_eq!(read_verified(&d, "missing.pb", false), None);
        // A directory where a file should be: unreadable, ignored.
        std::fs::create_dir_all(d.join("dir.pb")).unwrap();
        assert_eq!(read_verified(&d, "dir.pb", false), None);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn queued_writes_are_visible_and_ordered() {
        let d = tmp("q");
        let s = Store::open(d.clone());
        s.write("x", b"1");
        s.remove("x");
        assert_eq!(s.read("x"), None, "the queued removal wins");
        s.write("x", b"2");
        assert_eq!(s.read("x").as_deref(), Some(&b"2"[..]));
        s.flush();
        assert_eq!(read_verified(&d, "x", false).as_deref(), Some(&b"2"[..]));
        drop(s);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn settle_time_follows_the_last_edit_and_the_last_live_control() {
        let t0 = Instant::now();
        let ms = Duration::from_millis;
        let mut q = Queue::default();
        assert_eq!(settled_due(&q, ms(100)), None);
        q.settled = Some(Settled { name: "sel".into(), data: Vec::new(), at: t0 });
        assert_eq!(settled_due(&q, ms(100)), Some(t0 + ms(100)));
        q.live_at = Some(t0 + ms(40)); // a knob still moving after the edit
        assert_eq!(settled_due(&q, ms(100)), Some(t0 + ms(140)));
        q.live_at = t0.checked_sub(ms(500)); // an old one doesn't hold it
        assert_eq!(settled_due(&q, ms(100)), Some(t0 + ms(100)));
    }

    #[test]
    fn settled_save_keeps_the_latest_and_lands_once_quiet() {
        let d = tmp("settle");
        let s = Store::with_settle(d.clone(), Duration::from_millis(50), false);
        s.write_settled("sel", b"a");
        s.write_settled("sel", b"b");
        assert_eq!(s.read("sel").as_deref(), Some(&b"b"[..]), "visible before it lands");
        let t0 = Instant::now();
        while s.settle_pending() {
            assert!(t0.elapsed() < Duration::from_secs(20), "the settled save never landed");
            std::thread::sleep(Duration::from_millis(5));
        }
        s.flush();
        assert_eq!(read_verified(&d, "sel", false).as_deref(), Some(&b"b"[..]));
        // A plain write / removal of the same file supersedes a pending settled one.
        s.write_settled("sel", b"c");
        s.remove("sel");
        s.flush();
        assert!(!d.join("sel").exists());
        drop(s);

        // Held while the live controls move; a flush or a clean exit writes it.
        let s = Store::with_settle(d.clone(), Duration::from_secs(3600), false);
        s.write_settled("sel", b"d");
        s.note_live();
        std::thread::sleep(Duration::from_millis(50));
        assert!(s.settle_pending() && !d.join("sel").exists(), "written before it settled");
        drop(s);
        assert_eq!(read_verified(&d, "sel", false).as_deref(), Some(&b"d"[..]));
        let _ = std::fs::remove_dir_all(&d);
    }
}
