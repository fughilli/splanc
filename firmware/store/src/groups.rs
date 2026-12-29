//! LED groups (docs/design/led-groups.md §1, §2.6): the device-side check of a
//! `submit_groups` frame.
//!
//! The device never decodes `LedGroups` into a struct (the firmware profile skips
//! it; a 4 KiB document would size every envelope). It hand-walks the frame once to
//! validate it, remembers where the `LedGroups` body sits inside the frame (the
//! frame is persisted verbatim, so that is also its offset in the file), and later
//! streams those bytes back out of flash for get_stored_map.
//!
//! Field numbers are hard-wired from `shared/protocol/proto/ledmapper.proto`:
//! `ClientMessage.submit_groups = 143`, `SubmitGroups { groups = 1, clear = 2 }`,
//! `LedGroups { map_id = 1, groups = 2 }`, `LedGroup { path = 1, ranges = 2,
//! color = 3 }`. The shared conformance cases (shared/testdata/ledgroups) pin them.

use micropb::WIRE_TYPE_LEN;

use crate::{read_varint, StoreError, ARM_SUBMIT_GROUPS};

/// The v1 limits (docs/design/led-groups.md §1.4).
pub const MAX_GROUPS: usize = 128;
pub const MAX_DEPTH: usize = 4;
pub const MAX_SEGMENT: usize = 24;
pub const MAX_PATH: usize = 63;
/// Encoded `LedGroups` bytes, on every target (one C6 upload stage).
pub const MAX_ENCODED: usize = 4096;

/// FNV-1a 32 (offset 0x811c9dc5, prime 0x01000193): `groups_hash` is this over the
/// exact `LedGroups` bytes as stored (§2.5).
pub fn fnv1a32(b: &[u8]) -> u32 {
    let mut h: u32 = 0x811c_9dc5;
    for &x in b {
        h ^= u32::from(x);
        h = h.wrapping_mul(0x0100_0193);
    }
    h
}

/// Where a `submit_groups` frame keeps its parts.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SubmitGroupsView {
    /// Byte offset of the `LedGroups` body (the bytes of `SubmitGroups.groups`)
    /// inside the frame; 0 with `body_len` 0 when the field is absent.
    pub body_off: usize,
    pub body_len: usize,
    /// `SubmitGroups.clear`: remove the stored groups instead.
    pub clear: bool,
}

/// What a valid `LedGroups` body holds.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct GroupsInfo {
    /// Number of `LedGroup` entries.
    pub groups: u32,
    /// [`fnv1a32`] of the body.
    pub hash: u32,
}

/// Why a `LedGroups` body was refused; [`GroupsError::code`] is the error code
/// the reply carries.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GroupsError {
    /// `LedGroups.map_id` is not the stored map's.
    MapMismatch,
    /// Malformed, a bad path, a bad range, a duplicate path or too many groups.
    BadGroups(&'static str),
    /// The body is over [`MAX_ENCODED`] bytes.
    TooLarge,
}

impl GroupsError {
    pub fn code(&self) -> &'static str {
        match self {
            GroupsError::MapMismatch => "map_mismatch",
            GroupsError::BadGroups(_) => "bad_groups",
            GroupsError::TooLarge => "groups_too_large",
        }
    }
    pub fn message(&self) -> &'static str {
        match self {
            GroupsError::MapMismatch => "the groups were made for a different map",
            GroupsError::BadGroups(m) => m,
            GroupsError::TooLarge => "the groups are over 4096 bytes",
        }
    }
}

/// Skip one field of wire type `wt` at `*p` (bounded by `end`).
fn skip(buf: &[u8], p: &mut usize, wt: u8, end: usize) -> Result<(), StoreError> {
    match wt {
        0 => {
            read_varint(buf, p)?;
        }
        1 => *p = p.checked_add(8).ok_or(StoreError::Decode)?,
        2 => {
            let n = read_varint(buf, p)? as usize;
            *p = p.checked_add(n).ok_or(StoreError::Decode)?;
        }
        5 => *p = p.checked_add(4).ok_or(StoreError::Decode)?,
        _ => return Err(StoreError::Decode),
    }
    if *p > end {
        return Err(StoreError::Decode);
    }
    Ok(())
}

/// A length-delimited field's `[start, end)` at `*p` (after its tag), advancing `*p`.
fn len_field(buf: &[u8], p: &mut usize, end: usize) -> Result<(usize, usize), StoreError> {
    let n = read_varint(buf, p)? as usize;
    let s = *p;
    let e = s.checked_add(n).ok_or(StoreError::Decode)?;
    if e > end {
        return Err(StoreError::Decode);
    }
    *p = e;
    Ok((s, e))
}

/// Find the parts of a `ClientMessage{submit_groups}` frame. `Ok(None)`: a
/// well-formed frame of another arm; `Err`: malformed.
pub fn parse_submit_groups(frame: &[u8]) -> Result<Option<SubmitGroupsView>, StoreError> {
    let mut p = 0usize;
    let tag = read_varint(frame, &mut p)?;
    if (tag & 0x7) != u64::from(WIRE_TYPE_LEN) || (tag >> 3) as u32 != ARM_SUBMIT_GROUPS {
        return Ok(None);
    }
    let (s, end) = len_field(frame, &mut p, frame.len())?;
    p = s;
    let mut v = SubmitGroupsView { body_off: 0, body_len: 0, clear: false };
    while p < end {
        let tag = read_varint(frame, &mut p)?;
        let (field, wt) = ((tag >> 3) as u32, (tag & 0x7) as u8);
        match (field, wt) {
            (1, 2) => {
                let (a, b) = len_field(frame, &mut p, end)?;
                v.body_off = a;
                v.body_len = b - a;
            }
            (2, 0) => v.clear = read_varint(frame, &mut p)? != 0,
            (_, wt) => skip(frame, &mut p, wt, end)?,
        }
    }
    Ok(Some(v))
}

/// The ClientMessage field the player appends to a stored groups.pb (outside the
/// submit_groups message, so a reader that only takes that message, 1.19.5's
/// included, skips it): fixed32, the position hash of the map the groups were stored
/// with. A groups.pb that carries another map's hash is that map's, whatever its
/// map_id says. Never sent by an app.
pub const GROUPS_MAP_TAG_FIELD: u32 = 2001;

/// The trailer the player appends to a stored submit_groups frame for map
/// position hash `hash`.
pub fn groups_map_tag(hash: u32) -> [u8; 6] {
    let t = (GROUPS_MAP_TAG_FIELD << 3) | 5;
    let h = hash.to_le_bytes();
    [(t as u8 & 0x7f) | 0x80, (t >> 7) as u8, h[0], h[1], h[2], h[3]]
}

/// The map position hash a stored submit_groups frame carries (groups_map_tag), or
/// None: a frame without one (an app's, or a groups.pb from before 1.20.0).
pub fn stored_groups_map(frame: &[u8]) -> Option<u32> {
    let mut p = 0usize;
    let end = frame.len();
    while p < end {
        let tag = read_varint(frame, &mut p).ok()?;
        let (field, wt) = ((tag >> 3) as u32, (tag & 0x7) as u8);
        if field == GROUPS_MAP_TAG_FIELD && wt == 5 {
            let b = frame.get(p..p + 4)?;
            return Some(u32::from_le_bytes([b[0], b[1], b[2], b[3]]));
        }
        skip(frame, &mut p, wt, end).ok()?;
    }
    None
}

/// One path segment: `[a-z0-9_]{1,24}`.
fn segment_ok(s: &[u8]) -> bool {
    !s.is_empty() && s.len() <= MAX_SEGMENT && s.iter().all(|&c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'_')
}

/// A group path (§1.1): 1..4 dot-separated segments, at most 63 bytes.
pub fn path_ok(path: &[u8]) -> bool {
    if path.is_empty() || path.len() > MAX_PATH {
        return false;
    }
    let mut n = 0;
    for seg in path.split(|&c| c == b'.') {
        n += 1;
        if n > MAX_DEPTH || !segment_ok(seg) {
            return false;
        }
    }
    true
}

/// Validate one `LedGroup` in `body[s..e]`; returns its path's `[start, end)`.
fn check_group(body: &[u8], s: usize, e: usize, led_count: u32) -> Result<(usize, usize), GroupsError> {
    let bad = |_: StoreError| GroupsError::BadGroups("malformed groups");
    let mut p = s;
    let mut path = (0usize, 0usize);
    // A range is a (start, count) pair; ranges may come packed or one per field.
    let mut pending: Option<u32> = None;
    let pair = |v: u64, pending: &mut Option<u32>| -> Result<(), GroupsError> {
        let v = u32::try_from(v).map_err(|_| GroupsError::BadGroups("LED id out of range"))?;
        match pending.take() {
            None => *pending = Some(v),
            Some(start) => {
                if v == 0 {
                    return Err(GroupsError::BadGroups("a range has count 0"));
                }
                if u64::from(start) + u64::from(v) > u64::from(led_count) {
                    return Err(GroupsError::BadGroups("a range goes past the map's LED count"));
                }
            }
        }
        Ok(())
    };
    while p < e {
        let tag = read_varint(body, &mut p).map_err(bad)?;
        let (field, wt) = ((tag >> 3) as u32, (tag & 0x7) as u8);
        match (field, wt) {
            (1, 2) => path = len_field(body, &mut p, e).map_err(bad)?,
            (2, 2) => {
                let (a, b) = len_field(body, &mut p, e).map_err(bad)?;
                let mut q = a;
                while q < b {
                    let v = read_varint(body, &mut q).map_err(bad)?;
                    if q > b {
                        return Err(GroupsError::BadGroups("malformed groups"));
                    }
                    pair(v, &mut pending)?;
                }
            }
            (2, 0) => {
                let v = read_varint(body, &mut p).map_err(bad)?;
                pair(v, &mut pending)?;
            }
            (3, 0) => {
                read_varint(body, &mut p).map_err(bad)?;
            }
            (_, wt) => skip(body, &mut p, wt, e).map_err(bad)?,
        }
    }
    if pending.is_some() {
        return Err(GroupsError::BadGroups("ranges must be [start, count] pairs"));
    }
    if !path_ok(&body[path.0..path.1]) {
        return Err(GroupsError::BadGroups(
            "group name: use 1-4 dot-separated names of a-z, 0-9 and _",
        ));
    }
    Ok(path)
}

/// Validate a `LedGroups` body against the stored map (§2.6): well-formed, `map_id`
/// equal to the stored map's (`map_mismatch`), at most 128 groups, every path in the
/// §1.1 grammar and unique, every range `count >= 1` and `start + count <=
/// led_count`, and the body at most 4096 bytes (`groups_too_large`). Anything else
/// is `bad_groups`.
pub fn check_groups(body: &[u8], led_count: u32, map_id: &str) -> Result<GroupsInfo, GroupsError> {
    if body.len() > MAX_ENCODED {
        return Err(GroupsError::TooLarge);
    }
    let bad = |_: StoreError| GroupsError::BadGroups("malformed groups");
    let end = body.len();
    // Pass 1: the structure and the map id (a document for another map is
    // `map_mismatch`, whatever its ranges say).
    let mut p = 0usize;
    let mut id = (0usize, 0usize);
    while p < end {
        let tag = read_varint(body, &mut p).map_err(bad)?;
        let (field, wt) = ((tag >> 3) as u32, (tag & 0x7) as u8);
        match (field, wt) {
            (1, 2) => id = len_field(body, &mut p, end).map_err(bad)?,
            (_, wt) => skip(body, &mut p, wt, end).map_err(bad)?,
        }
    }
    if &body[id.0..id.1] != map_id.as_bytes() {
        return Err(GroupsError::MapMismatch);
    }
    // Pass 2: every group. Each one's path (start, end) in `body`, for the
    // duplicate check.
    let mut paths = [(0u16, 0u16); MAX_GROUPS];
    let mut n = 0usize;
    p = 0;
    while p < end {
        let tag = read_varint(body, &mut p).map_err(bad)?;
        let (field, wt) = ((tag >> 3) as u32, (tag & 0x7) as u8);
        match (field, wt) {
            (2, 2) => {
                let (s, e) = len_field(body, &mut p, end).map_err(bad)?;
                if n == MAX_GROUPS {
                    return Err(GroupsError::BadGroups("more than 128 groups"));
                }
                let (a, b) = check_group(body, s, e, led_count)?;
                let path = &body[a..b];
                if paths[..n].iter().any(|&(x, y)| &body[x as usize..y as usize] == path) {
                    return Err(GroupsError::BadGroups("two groups have the same name"));
                }
                paths[n] = (a as u16, b as u16);
                n += 1;
            }
            (_, wt) => skip(body, &mut p, wt, end).map_err(bad)?,
        }
    }
    Ok(GroupsInfo { groups: n as u32, hash: fnv1a32(body) })
}
