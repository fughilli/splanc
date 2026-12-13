//! LED groups: the reference semantics (docs/design/led-groups.md §1).
//!
//! A fixture's map carries named, nested groups of LED ids (`core.face1`,
//! `tips.tip3`). Effects query them with `in_group`, `group_index`,
//! `group_count`, `group_t` and `group_child_t`; the compiler turns each query
//! into a link-time import, and [`crate::link::group_module`] evaluates these
//! rules per fixture into a small module. The same rules are implemented in TS
//! (`web/src/geom/ledGroups.ts`); a shared golden file pins the two together.
//!
//! * A **path** is 1..4 dot-separated segments of `[a-z0-9_]{1,24}`, ≤ 63 bytes.
//! * A path **exists** if some listed group has it or has it as a dotted prefix.
//! * `direct(p)` is the union of the ranges of the group with path `p`;
//!   `members(p)` adds the members of every child.
//! * The **children** of `p` are the distinct paths `p.x` that exist, in order
//!   of first appearance in the list.
//! * `in_group(p)`: LED ∈ members(p). `group_index(p)`: the first child (in
//!   child order) containing the LED, else -1. `group_count(p)`: the number of
//!   children. `group_t(p)`: `q/65535` with `q = floor((rank·65535 + (n−1) div 2)
//!   / (n−1))` (0 when n = 1) over the sorted members. `group_child_t(p)`:
//!   `group_t` of the child `group_index(p)` names (0 when none).
//! * A missing path reads false, -1, 0, 0, 0.

use std::collections::HashMap;

/// One listed group: its path, its directly listed LEDs as flat `[start, count,
/// ...]` pairs, and a display colour (0 = automatic).
#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub struct GroupDef {
    pub path: String,
    pub ranges: Vec<u32>,
    pub color: u32,
}

/// A fixture's groups (the `LedGroups` message).
#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub struct Groups {
    pub map_id: String,
    pub groups: Vec<GroupDef>,
}

/// The group query built-ins.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GroupFn {
    InGroup,
    Index,
    Count,
    T,
    ChildT,
}

impl GroupFn {
    pub fn from_name(s: &str) -> Option<GroupFn> {
        Some(match s {
            "in_group" => GroupFn::InGroup,
            "group_index" => GroupFn::Index,
            "group_count" => GroupFn::Count,
            "group_t" => GroupFn::T,
            "group_child_t" => GroupFn::ChildT,
            _ => return None,
        })
    }
    pub fn name(self) -> &'static str {
        match self {
            GroupFn::InGroup => "in_group",
            GroupFn::Index => "group_index",
            GroupFn::Count => "group_count",
            GroupFn::T => "group_t",
            GroupFn::ChildT => "group_child_t",
        }
    }
    /// The encoded value for a missing path / non-member.
    pub fn default_raw(self) -> i32 {
        match self {
            GroupFn::Index => -1,
            _ => 0,
        }
    }
}

/// A validation finding (codes as `web/src/geom/ledGroups.ts`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GroupIssue {
    pub path: Option<String>,
    /// "bad_path" | "duplicate" | "out_of_range" | "too_many" | "too_large" | "empty_range".
    pub code: &'static str,
    pub msg: String,
}

/// v1 limits (§1.4).
pub const MAX_GROUPS: usize = 128;
pub const MAX_DEPTH: usize = 4;
pub const MAX_SEGMENT: usize = 24;
pub const MAX_PATH: usize = 63;
pub const MAX_ENCODED_BYTES: usize = 4096;

/// Whether `p` is a valid group path (§1.1).
pub fn valid_path(p: &str) -> bool {
    if p.is_empty() || p.len() > MAX_PATH {
        return false;
    }
    let mut n = 0;
    for seg in p.split('.') {
        n += 1;
        if seg.is_empty()
            || seg.len() > MAX_SEGMENT
            || !seg.bytes().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'_')
        {
            return false;
        }
    }
    n <= MAX_DEPTH
}

fn varint_len(mut v: u64) -> usize {
    let mut n = 1;
    while v >= 0x80 {
        v >>= 7;
        n += 1;
    }
    n
}

fn put_varint(out: &mut Vec<u8>, mut v: u64) {
    while v >= 0x80 {
        out.push((v as u8) | 0x80);
        v >>= 7;
    }
    out.push(v as u8);
}

/// The canonical protobuf encoding of `LedGroups` (proto3: fields in number
/// order, defaults omitted, `ranges` packed) — what a host sends and the
/// device hashes ([`groups_hash`]). Hosts must use the device-reported hash
/// after a pull (§2.5); this is for hosts that encode the groups themselves.
pub fn encode_groups(g: &Groups) -> Vec<u8> {
    let mut out = Vec::new();
    if !g.map_id.is_empty() {
        out.push(0x0a);
        put_varint(&mut out, g.map_id.len() as u64);
        out.extend_from_slice(g.map_id.as_bytes());
    }
    for d in &g.groups {
        let mut m = Vec::new();
        if !d.path.is_empty() {
            m.push(0x0a);
            put_varint(&mut m, d.path.len() as u64);
            m.extend_from_slice(d.path.as_bytes());
        }
        if !d.ranges.is_empty() {
            let plen: usize = d.ranges.iter().map(|&r| varint_len(r as u64)).sum();
            m.push(0x12);
            put_varint(&mut m, plen as u64);
            for &r in &d.ranges {
                put_varint(&mut m, r as u64);
            }
        }
        if d.color != 0 {
            m.push(0x18);
            put_varint(&mut m, d.color as u64);
        }
        out.push(0x12);
        put_varint(&mut out, m.len() as u64);
        out.extend_from_slice(&m);
    }
    out
}

/// FNV-1a 32 of [`encode_groups`] (§2.5 groups_hash).
pub fn groups_hash(g: &Groups) -> u32 {
    crate::fnv1a32(&encode_groups(g))
}

/// Validate `g` against a map of `led_count` LEDs (§1.1, §1.2, §1.4).
pub fn validate(g: &Groups, led_count: u32) -> Vec<GroupIssue> {
    let mut out = Vec::new();
    if g.groups.len() > MAX_GROUPS {
        out.push(GroupIssue {
            path: None,
            code: "too_many",
            msg: format!("{} groups (at most {MAX_GROUPS})", g.groups.len()),
        });
    }
    let mut seen: HashMap<&str, ()> = HashMap::new();
    for d in &g.groups {
        let p = Some(d.path.clone());
        if !valid_path(&d.path) {
            out.push(GroupIssue {
                path: p.clone(),
                code: "bad_path",
                msg: format!(
                    "group name '{}': use 1-4 dot-separated names of a-z, 0-9 and _ (e.g. \"tips.tip3\")",
                    d.path
                ),
            });
        }
        if seen.insert(&d.path, ()).is_some() {
            out.push(GroupIssue {
                path: p.clone(),
                code: "duplicate",
                msg: format!("group '{}' is listed twice", d.path),
            });
        }
        if d.ranges.len() % 2 != 0 {
            out.push(GroupIssue {
                path: p.clone(),
                code: "empty_range",
                msg: format!("group '{}': ranges must be [start, count] pairs", d.path),
            });
        }
        for r in d.ranges.chunks_exact(2) {
            if r[1] == 0 {
                out.push(GroupIssue {
                    path: p.clone(),
                    code: "empty_range",
                    msg: format!("group '{}': a range starting at {} has no LEDs", d.path, r[0]),
                });
            } else if r[0] as u64 + r[1] as u64 > led_count as u64 {
                out.push(GroupIssue {
                    path: p.clone(),
                    code: "out_of_range",
                    msg: format!(
                        "group '{}': LEDs {}..{} are past the map's {} LEDs",
                        d.path,
                        r[0],
                        r[0] as u64 + r[1] as u64 - 1,
                        led_count
                    ),
                });
            }
        }
    }
    let n = encode_groups(g).len();
    if n > MAX_ENCODED_BYTES {
        out.push(GroupIssue {
            path: None,
            code: "too_large",
            msg: format!("the groups encode to {n} bytes (at most {MAX_ENCODED_BYTES}): use fewer, longer LED runs"),
        });
    }
    out
}

/// One resolved path.
#[derive(Clone, Debug, Default)]
pub struct ResolvedGroup {
    /// Sorted, deduplicated member LED ids (< led_count).
    pub members: Vec<u32>,
    /// Child paths in order of first appearance.
    pub children: Vec<String>,
}

/// Every existing path resolved: members and children (§1.2).
#[derive(Clone, Debug, Default)]
pub struct Resolved {
    pub led_count: u32,
    pub by_path: HashMap<String, ResolvedGroup>,
    /// Top-level paths in order of first appearance.
    pub roots: Vec<String>,
}

fn add_ids(out: &mut Vec<u32>, ranges: &[u32], led_count: u32) {
    for r in ranges.chunks_exact(2) {
        let end = (r[0] as u64 + r[1] as u64).min(led_count as u64) as u32;
        out.extend(r[0]..end.max(r[0]));
    }
}

/// Resolve `g` for a map of `led_count` LEDs. Ids ≥ `led_count` are ignored
/// (hosts and the device refuse them; see [`validate`]).
pub fn resolve(g: &Groups, led_count: u32) -> Resolved {
    let mut direct: HashMap<String, Vec<u32>> = HashMap::new();
    let mut children: HashMap<String, Vec<String>> = HashMap::new();
    let mut order: Vec<String> = Vec::new(); // every existing path, first appearance
    for d in &g.groups {
        let segs: Vec<&str> = d.path.split('.').collect();
        for l in 1..=segs.len() {
            let child = segs[..l].join(".");
            let parent = segs[..l - 1].join(".");
            let cs = children.entry(parent).or_default();
            if !cs.contains(&child) {
                cs.push(child.clone());
            }
            if !direct.contains_key(&child) {
                direct.insert(child.clone(), Vec::new());
                order.push(child);
            }
        }
        add_ids(direct.get_mut(&d.path).expect("inserted above"), &d.ranges, led_count);
    }
    // Members bottom-up: deeper paths first.
    let mut by_depth = order.clone();
    by_depth.sort_by_key(|p| std::cmp::Reverse(p.matches('.').count()));
    let mut by_path: HashMap<String, ResolvedGroup> = HashMap::new();
    for p in &by_depth {
        let mut m = direct.remove(p).unwrap_or_default();
        let cs = children.get(p).cloned().unwrap_or_default();
        for c in &cs {
            if let Some(rc) = by_path.get(c) {
                m.extend_from_slice(&rc.members);
            }
        }
        m.sort_unstable();
        m.dedup();
        by_path.insert(p.clone(), ResolvedGroup { members: m, children: cs });
    }
    let roots = children.get("").cloned().unwrap_or_default();
    Resolved { led_count, by_path, roots }
}

/// `q` for rank `rank` of `n` members (§1.3).
pub fn unit_q(rank: u32, n: u32) -> i32 {
    if n <= 1 {
        0
    } else {
        ((rank as u64 * 65535 + (n as u64 - 1) / 2) / (n as u64 - 1)) as i32
    }
}

impl Resolved {
    pub fn exists(&self, path: &str) -> bool {
        self.by_path.contains_key(path)
    }

    pub fn get(&self, path: &str) -> Option<&ResolvedGroup> {
        self.by_path.get(path)
    }

    fn child_index(&self, g: &ResolvedGroup, led: u32) -> i32 {
        for (k, c) in g.children.iter().enumerate() {
            if self.by_path.get(c).is_some_and(|rc| rc.members.binary_search(&led).is_ok()) {
                return k as i32;
            }
        }
        -1
    }

    fn t_of(g: &ResolvedGroup, led: u32) -> i32 {
        match g.members.binary_search(&led) {
            Ok(rank) => unit_q(rank as u32, g.members.len() as u32),
            Err(_) => 0,
        }
    }

    /// The encoded value of `f(path)` at LED `led`: bool 0/1, int, or q
    /// (0..65535) for `group_t` / `group_child_t`.
    pub fn eval(&self, f: GroupFn, path: &str, led: u32) -> i32 {
        let Some(g) = self.by_path.get(path) else { return f.default_raw() };
        match f {
            GroupFn::InGroup => g.members.binary_search(&led).is_ok() as i32,
            GroupFn::Index => self.child_index(g, led),
            GroupFn::Count => g.children.len() as i32,
            GroupFn::T => Self::t_of(g, led),
            GroupFn::ChildT => match self.child_index(g, led) {
                -1 => 0,
                k => self.by_path.get(&g.children[k as usize]).map_or(0, |c| Self::t_of(c, led)),
            },
        }
    }

    /// `f(path)` for every LED `0..led_count` (the generator's input).
    pub fn eval_all(&self, f: GroupFn, path: &str) -> Vec<i32> {
        let n = self.led_count as usize;
        let d = f.default_raw();
        let Some(g) = self.by_path.get(path) else { return vec![d; n] };
        let mut v = vec![d; n];
        match f {
            GroupFn::InGroup => {
                for &m in &g.members {
                    v[m as usize] = 1;
                }
            }
            GroupFn::Count => v.fill(g.children.len() as i32),
            GroupFn::T => {
                let len = g.members.len() as u32;
                for (r, &m) in g.members.iter().enumerate() {
                    v[m as usize] = unit_q(r as u32, len);
                }
            }
            GroupFn::Index | GroupFn::ChildT => {
                // Later children first so the earliest child wins on overlap.
                for (k, c) in g.children.iter().enumerate().rev() {
                    let Some(rc) = self.by_path.get(c) else { continue };
                    let len = rc.members.len() as u32;
                    for (r, &m) in rc.members.iter().enumerate() {
                        v[m as usize] = if f == GroupFn::Index { k as i32 } else { unit_q(r as u32, len) };
                    }
                }
            }
        }
        v
    }
}

// --- JSON -------------------------------------------------------------------------

/// A minimal JSON value (the crate has no dependencies).
#[derive(Clone, Debug, PartialEq)]
pub enum Json {
    Null,
    Bool(bool),
    Num(f64),
    Str(String),
    Arr(Vec<Json>),
    Obj(Vec<(String, Json)>),
}

impl Json {
    pub fn get(&self, k: &str) -> Option<&Json> {
        match self {
            Json::Obj(kv) => kv.iter().find(|(kk, _)| kk == k).map(|(_, v)| v),
            _ => None,
        }
    }
}

struct JsonP<'a> {
    b: &'a [u8],
    i: usize,
}

impl JsonP<'_> {
    fn ws(&mut self) {
        while self.i < self.b.len() && self.b[self.i].is_ascii_whitespace() {
            self.i += 1;
        }
    }
    fn err<T>(&self, what: &str) -> Result<T, String> {
        Err(format!("bad JSON at byte {}: {what}", self.i))
    }
    fn lit(&mut self, s: &str) -> bool {
        if self.b[self.i..].starts_with(s.as_bytes()) {
            self.i += s.len();
            true
        } else {
            false
        }
    }
    fn value(&mut self, depth: u32) -> Result<Json, String> {
        if depth > 64 {
            return self.err("nested too deep");
        }
        self.ws();
        let Some(&c) = self.b.get(self.i) else { return self.err("unexpected end") };
        match c {
            b'{' => {
                self.i += 1;
                let mut kv = Vec::new();
                self.ws();
                if self.b.get(self.i) == Some(&b'}') {
                    self.i += 1;
                    return Ok(Json::Obj(kv));
                }
                loop {
                    self.ws();
                    let Json::Str(k) = self.value(depth + 1)? else { return self.err("expected a key") };
                    self.ws();
                    if self.b.get(self.i) != Some(&b':') {
                        return self.err("expected ':'");
                    }
                    self.i += 1;
                    let v = self.value(depth + 1)?;
                    kv.push((k, v));
                    self.ws();
                    match self.b.get(self.i) {
                        Some(b',') => self.i += 1,
                        Some(b'}') => {
                            self.i += 1;
                            return Ok(Json::Obj(kv));
                        }
                        _ => return self.err("expected ',' or '}'"),
                    }
                }
            }
            b'[' => {
                self.i += 1;
                let mut a = Vec::new();
                self.ws();
                if self.b.get(self.i) == Some(&b']') {
                    self.i += 1;
                    return Ok(Json::Arr(a));
                }
                loop {
                    a.push(self.value(depth + 1)?);
                    self.ws();
                    match self.b.get(self.i) {
                        Some(b',') => self.i += 1,
                        Some(b']') => {
                            self.i += 1;
                            return Ok(Json::Arr(a));
                        }
                        _ => return self.err("expected ',' or ']'"),
                    }
                }
            }
            b'"' => {
                self.i += 1;
                let mut s = String::new();
                loop {
                    let Some(&c) = self.b.get(self.i) else { return self.err("unterminated string") };
                    self.i += 1;
                    match c {
                        b'"' => return Ok(Json::Str(s)),
                        b'\\' => {
                            let Some(&e) = self.b.get(self.i) else { return self.err("bad escape") };
                            self.i += 1;
                            match e {
                                b'n' => s.push('\n'),
                                b't' => s.push('\t'),
                                b'r' => s.push('\r'),
                                b'b' => s.push('\u{8}'),
                                b'f' => s.push('\u{c}'),
                                b'u' => {
                                    let h = self.b.get(self.i..self.i + 4).and_then(|h| std::str::from_utf8(h).ok());
                                    let Some(cp) = h.and_then(|h| u32::from_str_radix(h, 16).ok()) else {
                                        return self.err("bad \\u escape");
                                    };
                                    self.i += 4;
                                    s.push(char::from_u32(cp).unwrap_or('\u{fffd}'));
                                }
                                other => s.push(other as char),
                            }
                        }
                        _ => {
                            // Re-decode multi-byte UTF-8 as a run.
                            let start = self.i - 1;
                            let mut end = self.i;
                            while end < self.b.len() && self.b[end] != b'"' && self.b[end] != b'\\' {
                                end += 1;
                            }
                            match std::str::from_utf8(&self.b[start..end]) {
                                Ok(t) => s.push_str(t),
                                Err(_) => return self.err("invalid UTF-8"),
                            }
                            self.i = end;
                        }
                    }
                }
            }
            b't' if self.lit("true") => Ok(Json::Bool(true)),
            b'f' if self.lit("false") => Ok(Json::Bool(false)),
            b'n' if self.lit("null") => Ok(Json::Null),
            _ => {
                let start = self.i;
                while self.i < self.b.len() && matches!(self.b[self.i], b'-' | b'+' | b'.' | b'e' | b'E' | b'0'..=b'9')
                {
                    self.i += 1;
                }
                std::str::from_utf8(&self.b[start..self.i])
                    .ok()
                    .and_then(|t| t.parse::<f64>().ok())
                    .map(Json::Num)
                    .map_or_else(|| self.err("expected a value"), Ok)
            }
        }
    }
}

/// Parse JSON text.
pub fn parse_json(s: &str) -> Result<Json, String> {
    let mut p = JsonP { b: s.as_bytes(), i: 0 };
    let v = p.value(0)?;
    p.ws();
    if p.i != p.b.len() {
        return p.err("trailing characters");
    }
    Ok(v)
}

fn json_u32(v: &Json, what: &str) -> Result<u32, String> {
    match v {
        Json::Num(n) if *n >= 0.0 && *n <= u32::MAX as f64 && n.fract() == 0.0 => Ok(*n as u32),
        _ => Err(format!("{what}: expected a non-negative integer")),
    }
}

/// `Groups` from JSON: `{"map_id": "..", "groups": [{"path": "..", "ranges":
/// [start, count, ...], "color": 0}]}` (also accepts `mapId`, and `ranges` as
/// `[[start, count], ...]`).
pub fn groups_from_json(s: &str) -> Result<Groups, String> {
    let j = parse_json(s)?;
    groups_from_value(&j)
}

/// [`groups_from_json`] on an already parsed value.
pub fn groups_from_value(j: &Json) -> Result<Groups, String> {
    let map_id = match j.get("map_id").or_else(|| j.get("mapId")) {
        Some(Json::Str(s)) => s.clone(),
        None | Some(Json::Null) => String::new(),
        _ => return Err("map_id: expected a string".into()),
    };
    let mut groups = Vec::new();
    match j.get("groups") {
        Some(Json::Arr(a)) => {
            for (i, g) in a.iter().enumerate() {
                let path = match g.get("path") {
                    Some(Json::Str(s)) => s.clone(),
                    _ => return Err(format!("groups[{i}].path: expected a string")),
                };
                let mut ranges = Vec::new();
                match g.get("ranges") {
                    Some(Json::Arr(rs)) => {
                        for r in rs {
                            match r {
                                Json::Arr(pair) => {
                                    for x in pair {
                                        ranges.push(json_u32(x, &format!("groups[{i}].ranges"))?);
                                    }
                                }
                                x => ranges.push(json_u32(x, &format!("groups[{i}].ranges"))?),
                            }
                        }
                    }
                    None | Some(Json::Null) => {}
                    _ => return Err(format!("groups[{i}].ranges: expected an array")),
                }
                let color = match g.get("color") {
                    None | Some(Json::Null) => 0,
                    Some(c) => json_u32(c, &format!("groups[{i}].color"))?,
                };
                groups.push(GroupDef { path, ranges, color });
            }
        }
        None | Some(Json::Null) => {}
        _ => return Err("groups: expected an array".into()),
    }
    Ok(Groups { map_id, groups })
}

/// JSON string literal for `s`.
pub fn json_str(s: &str) -> String {
    let mut o = String::with_capacity(s.len() + 2);
    o.push('"');
    for c in s.chars() {
        match c {
            '"' => o.push_str("\\\""),
            '\\' => o.push_str("\\\\"),
            '\n' => o.push_str("\\n"),
            c if (c as u32) < 0x20 => o.push_str(&format!("\\u{:04x}", c as u32)),
            c => o.push(c),
        }
    }
    o.push('"');
    o
}

/// The validation issues as JSON: `[{"path", "code", "msg"}]`.
pub fn issues_json(issues: &[GroupIssue]) -> String {
    let items: Vec<String> = issues
        .iter()
        .map(|i| {
            format!(
                "{{\"path\":{},\"code\":\"{}\",\"msg\":{}}}",
                i.path.as_deref().map_or("null".to_string(), json_str),
                i.code,
                json_str(&i.msg)
            )
        })
        .collect();
    format!("[{}]", items.join(","))
}
