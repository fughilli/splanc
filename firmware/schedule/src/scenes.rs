//! Scenes (docs/design/mesh-messaging.md §4): which stored effect each lamp set of a mesh
//! shows, cued on every member from one instant. This module is the model and its wire
//! form (the `Scene` / `SceneEntry` messages of ledmapper.proto), the member's file of
//! stored scenes and the rule that picks a member's own entry. The firmware's glue
//! (player_app scene_ffi.rs) stages the entry through the FX decks.
//!
//! The scenes file (`/lfs/scenes.pb`, written by main.cpp: temp + fsync + rename):
//!
//! ```text
//! "SC" | version 1 | n scenes | current id len | current id | cued anchor ms (i64 LE)
//!      | n × (len u8 | Scene body)
//! ```
//!
//! A Scene body is at most [`MAX_SCENE`] bytes: one StoreScene must fit a mesh_send.

use crate::rule::{Fields, Writer, WT_I32, WT_LEN, WT_VARINT};

/// Scenes a member keeps.
pub const MAX_SCENES: usize = 8;
/// Entries of one scene.
pub const MAX_ENTRIES: usize = 6;
/// Bytes of a scene id, a scene name and an entry's effect id.
pub const MAX_ID: usize = 24;
/// Nodes one entry names (when it names no lamp set).
pub const MAX_NODES: usize = 8;
/// The longest transition, ms.
pub const MAX_TRANSITION_MS: u32 = 600_000;
/// The largest Scene body (a StoreScene of it still fits a 200-byte mesh_send).
pub const MAX_SCENE: usize = 190;
/// The file header before the scenes: magic, version, count, the current id and anchor.
pub const HEADER_CAP: usize = 4 + 1 + MAX_ID + 8;
/// The largest scenes file.
pub const FILE_CAP: usize = HEADER_CAP + MAX_SCENES * (1 + MAX_SCENE);

const MAGIC: &[u8; 2] = b"SC";
const VERSION: u8 = 1;

/// One lamp set's part of a scene.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Entry<'a> {
    /// A mesh group id (1..255); 0 = `nodes`, or every member when none are named.
    pub lamp_set: u8,
    pub nodes: [u16; MAX_NODES],
    pub n_nodes: u8,
    pub effect_id: &'a [u8],
    pub transition_ms: u32,
    /// 0 = leave the brightness alone.
    pub brightness: f32,
}

impl Entry<'_> {
    /// Whether this entry names member `me` (in lamp sets `groups`).
    pub fn names(&self, me: u16, groups: &[u8]) -> bool {
        if self.lamp_set != 0 {
            return groups.contains(&self.lamp_set);
        }
        self.n_nodes == 0 || (me != 0 && self.nodes[..self.n_nodes as usize].contains(&me))
    }
}

/// Why a scene was refused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SceneError {
    Malformed,
    /// An id, name, effect id, node list or transition past its limit.
    BadField,
    /// No entries, or more than [`MAX_ENTRIES`].
    BadCount,
    TooBig,
}

/// A Scene body's header fields: its id and name (`entries` read on demand).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SceneView<'a> {
    pub id: &'a [u8],
    pub name: &'a [u8],
    pub n_entries: u8,
    body: &'a [u8],
}

impl<'a> SceneView<'a> {
    /// Parse and validate a whole Scene body.
    pub fn decode(b: &'a [u8]) -> Result<SceneView<'a>, SceneError> {
        if b.len() > MAX_SCENE {
            return Err(SceneError::TooBig);
        }
        let mut v = SceneView { id: &[], name: &[], n_entries: 0, body: b };
        let mut fs = Fields::new(b);
        for f in fs.by_ref() {
            match (f.number, f.wt) {
                (1, WT_LEN) => v.id = f.bytes,
                (2, WT_LEN) => v.name = f.bytes,
                (3, WT_LEN) => {
                    entry(f.bytes)?;
                    v.n_entries = v.n_entries.saturating_add(1);
                }
                (1..=3, _) => return Err(SceneError::Malformed),
                _ => {}
            }
        }
        if fs.bad {
            return Err(SceneError::Malformed);
        }
        if !text(v.id, 1) || !text(v.name, 0) {
            return Err(SceneError::BadField);
        }
        if v.n_entries == 0 || v.n_entries as usize > MAX_ENTRIES {
            return Err(SceneError::BadCount);
        }
        Ok(v)
    }

    /// The whole Scene body.
    pub fn body(&self) -> &'a [u8] {
        self.body
    }

    /// The entries, in order.
    pub fn entries(&self) -> impl Iterator<Item = Entry<'a>> {
        Fields::new(self.body).filter(|f| f.number == 3 && f.wt == WT_LEN).filter_map(|f| entry(f.bytes).ok())
    }

    /// Member `me`'s entry (the first that names it): its index and the entry.
    pub fn own(&self, me: u16, groups: &[u8]) -> Option<(usize, Entry<'a>)> {
        self.entries().enumerate().find(|(_, e)| e.names(me, groups))
    }
}

fn text(b: &[u8], min: usize) -> bool {
    (min..=MAX_ID).contains(&b.len()) && core::str::from_utf8(b).is_ok()
}

fn entry(b: &[u8]) -> Result<Entry<'_>, SceneError> {
    let mut e = Entry { lamp_set: 0, nodes: [0; MAX_NODES], n_nodes: 0, effect_id: &[], transition_ms: 0, brightness: 0.0 };
    let mut fs = Fields::new(b);
    for f in fs.by_ref() {
        match (f.number, f.wt) {
            (1, WT_VARINT) => e.lamp_set = u8::try_from(f.value).map_err(|_| SceneError::BadField)?,
            (2, WT_VARINT) => {
                let n = u16::try_from(f.value).ok().filter(|&n| n != 0 && n != 0xffff).ok_or(SceneError::BadField)?;
                if e.n_nodes as usize >= MAX_NODES {
                    return Err(SceneError::BadField);
                }
                e.nodes[e.n_nodes as usize] = n;
                e.n_nodes += 1;
            }
            // Packed (proto3's default for a repeated scalar).
            (2, WT_LEN) => {
                let mut i = 0;
                while i < f.bytes.len() {
                    let v = crate::rule::read_varint(f.bytes, &mut i).ok_or(SceneError::Malformed)?;
                    let n = u16::try_from(v).ok().filter(|&n| n != 0 && n != 0xffff).ok_or(SceneError::BadField)?;
                    if e.n_nodes as usize >= MAX_NODES {
                        return Err(SceneError::BadField);
                    }
                    e.nodes[e.n_nodes as usize] = n;
                    e.n_nodes += 1;
                }
            }
            (3, WT_LEN) => e.effect_id = f.bytes,
            (4, WT_VARINT) => e.transition_ms = u32::try_from(f.value).map_err(|_| SceneError::BadField)?,
            (5, WT_I32) => e.brightness = f32::from_bits(f.value as u32),
            (1..=5, _) => return Err(SceneError::Malformed),
            _ => {}
        }
    }
    if fs.bad {
        return Err(SceneError::Malformed);
    }
    if !text(e.effect_id, 1)
        || e.transition_ms > MAX_TRANSITION_MS
        || !(0.0..=1.0).contains(&e.brightness)
        || (e.lamp_set != 0 && e.n_nodes != 0)
    {
        return Err(SceneError::BadField);
    }
    Ok(e)
}

/// The scene shown last (the file's header): its id and the cue's anchor (UTC ms; 0 = at
/// once / unknown).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Current<'a> {
    pub id: &'a [u8],
    pub anchor_ms: i64,
}

/// The file's header; an absent or foreign file reads as empty.
pub fn current(file: &[u8]) -> Current<'_> {
    parse_header(file).map(|(c, _, _)| c).unwrap_or(Current { id: &[], anchor_ms: 0 })
}

fn parse_header(file: &[u8]) -> Option<(Current<'_>, usize, usize)> {
    if file.get(..2)? != MAGIC || *file.get(2)? != VERSION {
        return None;
    }
    let n = *file.get(3)? as usize;
    let il = *file.get(4)? as usize;
    if il > MAX_ID || n > MAX_SCENES {
        return None;
    }
    let id = file.get(5..5 + il)?;
    let anchor_ms = i64::from_le_bytes(file.get(5 + il..13 + il)?.try_into().ok()?);
    Some((Current { id, anchor_ms }, n, 13 + il))
}

/// The stored Scene bodies, in file order (a torn tail ends the list).
pub fn bodies(file: &[u8]) -> impl Iterator<Item = &[u8]> {
    let (n, mut o) = parse_header(file).map_or((0, 0), |(_, n, o)| (n, o));
    let mut k = 0;
    core::iter::from_fn(move || {
        if k >= n {
            return None;
        }
        let l = *file.get(o)? as usize;
        let b = file.get(o + 1..o + 1 + l)?;
        o += 1 + l;
        k += 1;
        Some(b)
    })
}

/// The stored scene `id`.
pub fn find<'a>(file: &'a [u8], id: &[u8]) -> Option<SceneView<'a>> {
    bodies(file).filter_map(|b| SceneView::decode(b).ok()).find(|s| s.id == id)
}

/// Why a file change was refused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StoreError {
    Bad(SceneError),
    Full,
    NotFound,
    /// The new file does not fit `out`.
    NoRoom,
}

/// `file` with `scene` stored (replacing the one with its id; appended otherwise) into
/// `out`. Returns the new file's length.
pub fn store(file: &[u8], scene: &[u8], out: &mut [u8]) -> Result<usize, StoreError> {
    let v = SceneView::decode(scene).map_err(StoreError::Bad)?;
    let cur = current(file);
    let mut n = 0usize;
    let mut replaced = false;
    let mut w = FileWriter::new(out, cur)?;
    for b in bodies(file) {
        let same = SceneView::decode(b).is_ok_and(|s| s.id == v.id);
        w.push(if same { scene } else { b })?;
        replaced |= same;
        n += 1;
    }
    if !replaced {
        if n >= MAX_SCENES {
            return Err(StoreError::Full);
        }
        w.push(scene)?;
    }
    Ok(w.finish())
}

/// `file` without scene `id` into `out` (the current scene too, when it is that one).
pub fn delete(file: &[u8], id: &[u8], out: &mut [u8]) -> Result<usize, StoreError> {
    let mut cur = current(file);
    if cur.id == id {
        cur = Current { id: &[], anchor_ms: 0 };
    }
    let mut w = FileWriter::new(out, cur)?;
    let mut found = false;
    for b in bodies(file) {
        if SceneView::decode(b).is_ok_and(|s| s.id == id) {
            found = true;
        } else {
            w.push(b)?;
        }
    }
    if !found {
        return Err(StoreError::NotFound);
    }
    Ok(w.finish())
}

/// `file` with the current scene set to `id` (cued at `anchor_ms`) into `out`.
pub fn set_current(file: &[u8], id: &[u8], anchor_ms: i64, out: &mut [u8]) -> Result<usize, StoreError> {
    if id.len() > MAX_ID {
        return Err(StoreError::Bad(SceneError::BadField));
    }
    let mut w = FileWriter::new(out, Current { id, anchor_ms })?;
    for b in bodies(file) {
        w.push(b)?;
    }
    Ok(w.finish())
}

struct FileWriter<'a> {
    out: &'a mut [u8],
    o: usize,
}

impl<'a> FileWriter<'a> {
    fn new(out: &'a mut [u8], cur: Current<'_>) -> Result<FileWriter<'a>, StoreError> {
        let il = cur.id.len();
        if out.len() < 13 + il {
            return Err(StoreError::NoRoom);
        }
        out[..3].copy_from_slice(&[MAGIC[0], MAGIC[1], VERSION]);
        out[3] = 0;
        out[4] = il as u8;
        out[5..5 + il].copy_from_slice(cur.id);
        out[5 + il..13 + il].copy_from_slice(&cur.anchor_ms.to_le_bytes());
        Ok(FileWriter { out, o: 13 + il })
    }

    fn push(&mut self, b: &[u8]) -> Result<(), StoreError> {
        if b.len() > MAX_SCENE || self.o + 1 + b.len() > self.out.len() {
            return Err(StoreError::NoRoom);
        }
        self.out[self.o] = b.len() as u8;
        self.out[self.o + 1..self.o + 1 + b.len()].copy_from_slice(b);
        self.o += 1 + b.len();
        self.out[3] += 1;
        Ok(())
    }

    fn finish(self) -> usize {
        self.o
    }
}

/// Write a Scene body (the tests' and the gateway catch-up's encoder).
pub fn write_scene(w: &mut Writer, id: &[u8], name: &[u8], entries: &[Entry]) {
    w.bytes(1, id);
    if !name.is_empty() {
        w.bytes(2, name);
    }
    for e in entries {
        w.message(3, |w| {
            if e.lamp_set != 0 {
                w.uint(1, u64::from(e.lamp_set));
            }
            for &n in &e.nodes[..e.n_nodes as usize] {
                w.uint(2, u64::from(n));
            }
            w.bytes(3, e.effect_id);
            if e.transition_ms != 0 {
                w.uint(4, u64::from(e.transition_ms));
            }
            if e.brightness != 0.0 {
                w.float(5, e.brightness);
            }
        });
    }
}
