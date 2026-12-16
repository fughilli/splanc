//! The group-module generator (docs/design/led-groups.md §4.3).
//!
//! A core `.fxb` with group queries carries an IMPORTS table; for each fixture
//! this builds the small `FXM1` module that fills those slots from the
//! fixture's groups: one bytecode function `f(led_id) -> i32` per slot, which
//! the device's linker (fx_vm `link.rs`) evaluates once per LED at link time
//! into packed lanes. Each per-LED function is encoded both as a balanced
//! binary search over the runs of equal (or, for `group_t`, linearly rising)
//! values and as a bounds-checked table, and the smaller wins. Per-fixture
//! constants (`group_count`) are a single push.

use crate::groups::{json_str, GroupFn, Groups, Resolved};
use crate::{ImportInfo, IMPORT_FIXTURE_CONST, IMPORT_RET_BOOL, IMPORT_RET_UNIT};

/// Module format constants (fx_vm::link).
pub const MODULE_MAGIC: &[u8; 4] = b"FXM1";
pub const MODULE_VERSION: u8 = 1;
pub const MODULE_HEADER: usize = 24;
pub const EMPTY_ENTRY: u16 = 0xFFFF;

mod mop {
    pub const PUSH_CONST: u8 = 0x00;
    pub const LOAD_LOCAL: u8 = 0x04;
    pub const ADD_I: u8 = 0x23;
    pub const SUB_I: u8 = 0x24;
    pub const MUL_I: u8 = 0x25;
    pub const DIV_I: u8 = 0x26;
    pub const BR_CMP_I: u8 = 0x68;
    pub const RET: u8 = 0x21;
    pub const LOAD_TAB: u8 = 0xF0;
}

/// One slot of a generated module.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SlotOut {
    pub slot: u8,
    pub sym: String,
    /// "ok" | "missing" | "dropped".
    pub state: &'static str,
    /// "const" | "tree" | "bitmap" | "i8" | "i16" | "u16".
    pub encoding: &'static str,
    /// Code + data + consts this slot's function adds (before dedup).
    pub bytes: usize,
    pub lane_bits: u8,
}

/// A generated module and what went into it.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ModuleOut {
    /// The `.fxm`; EMPTY when no slot resolved to anything (nothing to send).
    pub fxm: Vec<u8>,
    /// FNV-1a of `fxm` (0 when empty).
    pub module_hash: u32,
    pub import_hash: u32,
    pub slots: Vec<SlotOut>,
    /// Paths the core queries that this fixture doesn't have (deduplicated).
    pub missing: Vec<String>,
    pub warnings: Vec<String>,
}

impl ModuleOut {
    /// The report as JSON (everything but `fxm`), field names as in TS
    /// (`moduleHash`, `importHash`, ... are the wasm wrapper's job).
    pub fn report_json(&self) -> String {
        let slots: Vec<String> = self
            .slots
            .iter()
            .map(|s| {
                format!(
                    "{{\"slot\":{},\"sym\":{},\"state\":\"{}\",\"encoding\":\"{}\",\"bytes\":{},\"lane_bits\":{}}}",
                    s.slot,
                    json_str(&s.sym),
                    s.state,
                    s.encoding,
                    s.bytes,
                    s.lane_bits
                )
            })
            .collect();
        let strs = |v: &[String]| v.iter().map(|s| json_str(s)).collect::<Vec<_>>().join(",");
        format!(
            "{{\"module_hash\":{},\"import_hash\":{},\"fxm_bytes\":{},\"slots\":[{}],\"missing\":[{}],\"warnings\":[{}]}}",
            self.module_hash,
            self.import_hash,
            self.fxm.len(),
            slots.join(","),
            strs(&self.missing),
            strs(&self.warnings)
        )
    }
}

/// A core's imports (empty when it has none); an error for a buffer that
/// isn't an `.fxb`.
pub fn imports_of(core_fxb: &[u8]) -> Result<Vec<ImportInfo>, String> {
    if core_fxb.len() < 18 || &core_fxb[0..4] != b"FXB1" {
        return Err("not an .fxb (bad magic or too short)".into());
    }
    Ok(crate::fxb_imports(core_fxb))
}

/// Imports as JSON: `[{"slot","fn","group","class","ret","sym"}]`.
pub fn imports_json(imports: &[ImportInfo]) -> String {
    let items: Vec<String> = imports
        .iter()
        .map(|i| {
            format!(
                "{{\"slot\":{},\"fn\":{},\"group\":{},\"class\":{},\"ret\":{},\"sym\":{}}}",
                i.slot,
                json_str(&i.func),
                json_str(&i.path),
                i.class,
                i.ret,
                json_str(&i.sym())
            )
        })
        .collect();
    format!("[{}]", items.join(","))
}

/// Module instructions before assembly (consts by value, tables by blob).
#[derive(Clone, Debug)]
enum MIns {
    Push(i32),
    Local,
    AddI,
    SubI,
    MulI,
    DivI,
    /// BrCmpI kind; branch over `rel` bytes when the compare is FALSE.
    Br(u8, u16),
    Ret,
    /// LoadTab: offset within this function's data blob, count, encoding.
    Tab(u16, u16, u8),
}

fn mins_len(i: &MIns) -> usize {
    match i {
        MIns::Push(_) | MIns::Local => 3,
        MIns::AddI | MIns::SubI | MIns::MulI | MIns::DivI => 1,
        MIns::Br(..) => 4,
        MIns::Ret => 2,
        MIns::Tab(..) => 6,
    }
}

fn code_len(v: &[MIns]) -> usize {
    v.iter().map(mins_len).sum()
}

/// One slot's function.
#[derive(Clone, Debug)]
struct Func {
    code: Vec<MIns>,
    data: Vec<u8>,
    encoding: &'static str,
    lane_bits: u8,
}

impl Func {
    fn consts(&self) -> Vec<i32> {
        let mut c: Vec<i32> =
            self.code.iter().filter_map(|i| if let MIns::Push(v) = i { Some(*v) } else { None }).collect();
        c.sort_unstable();
        c.dedup();
        c
    }
    /// Code + data + its distinct consts (an upper bound: the pool dedups).
    fn bytes(&self) -> usize {
        code_len(&self.code) + self.data.len() + 4 * self.consts().len()
    }
}

/// A run of LEDs `lo..=hi` with one leaf: a constant, or (UNIT) the linear
/// `q(id - lo + r0, n)`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Leaf {
    Const(i32),
    Unit { lo: u32, r0: u32, n: u32 },
}

fn leaf_code(l: Leaf) -> Vec<MIns> {
    match l {
        Leaf::Const(v) => vec![MIns::Push(v), MIns::Ret],
        Leaf::Unit { n, .. } if n <= 1 => vec![MIns::Push(0), MIns::Ret],
        Leaf::Unit { lo, r0, n } => vec![
            MIns::Local,
            MIns::Push(r0 as i32 - lo as i32),
            MIns::AddI,
            MIns::Push(65535),
            MIns::MulI,
            MIns::Push(((n - 1) / 2) as i32),
            MIns::AddI,
            MIns::Push((n - 1) as i32),
            MIns::DivI,
            MIns::Ret,
        ],
    }
}

/// Balanced binary search over runs `[(start, leaf)]` (start ascending, the
/// first starting at 0).
fn tree_code(runs: &[(u32, Leaf)]) -> Vec<MIns> {
    if runs.len() == 1 {
        return leaf_code(runs[0].1);
    }
    let mid = runs.len() / 2;
    let left = tree_code(&runs[..mid]);
    let right = tree_code(&runs[mid..]);
    let mut v = vec![MIns::Local, MIns::Push(runs[mid].0 as i32), MIns::Br(0, code_len(&left) as u16)];
    v.extend(left);
    v.extend(right);
    v
}

/// The runs of `vals` (per LED) for return kind `ret`. UNIT: `ranks[id]` =
/// `Some((rank, n))` for a member, consecutive ids with rank + 1 and the same
/// `n` form one linear run.
fn runs_of(vals: &[i32], ranks: Option<&[Option<(u32, u32)>]>) -> Vec<(u32, Leaf)> {
    let mut runs: Vec<(u32, Leaf)> = Vec::new();
    for (id, &v) in vals.iter().enumerate() {
        let id = id as u32;
        let leaf = match ranks.and_then(|r| r[id as usize]) {
            Some((rank, n)) => Leaf::Unit { lo: id, r0: rank, n },
            None => Leaf::Const(v),
        };
        let extends = match (runs.last(), leaf) {
            (Some(&(_, Leaf::Const(a))), Leaf::Const(b)) => a == b,
            (Some(&(_, Leaf::Unit { lo, r0, n })), Leaf::Unit { r0: r1, n: n1, .. }) => n == n1 && r1 == r0 + (id - lo),
            _ => false,
        };
        if !extends {
            runs.push((id, leaf));
        }
    }
    if runs.is_empty() {
        runs.push((0, Leaf::Const(0)));
    }
    runs
}

/// The table encoding of a LED_CONST slot over the span of non-default ids.
fn table_func(vals: &[i32], ret: u8, default: i32) -> Func {
    let lo = vals.iter().position(|&v| v != default);
    let Some(lo) = lo else {
        return Func { code: vec![MIns::Push(default), MIns::Ret], data: Vec::new(), encoding: "const", lane_bits: 0 };
    };
    let hi = vals.iter().rposition(|&v| v != default).unwrap_or(lo);
    let span = &vals[lo..=hi];
    let (enc, encoding, data): (u8, &'static str, Vec<u8>) = match ret {
        IMPORT_RET_BOOL => {
            let mut d = vec![0u8; span.len().div_ceil(8)];
            for (i, &v) in span.iter().enumerate() {
                if v != 0 {
                    d[i / 8] |= 1 << (i % 8);
                }
            }
            (0, "bitmap", d)
        }
        IMPORT_RET_UNIT => (3, "u16", span.iter().flat_map(|&v| (v.clamp(0, 65535) as u16).to_le_bytes()).collect()),
        _ => {
            if span.iter().all(|&v| (-128..=127).contains(&v)) {
                (1, "i8", span.iter().map(|&v| v as i8 as u8).collect())
            } else {
                (2, "i16", span.iter().flat_map(|&v| (v.clamp(-32768, 32767) as i16).to_le_bytes()).collect())
            }
        }
    };
    let count = span.len() as u16;
    let body = vec![MIns::Local, MIns::Push(lo as i32), MIns::SubI, MIns::Tab(0, count, enc), MIns::Ret];
    let code = if default == 0 {
        // LoadTab reads 0 outside the table: no bounds check needed.
        body
    } else {
        let def = vec![MIns::Push(default), MIns::Ret];
        // id >= lo  (else default) ; id < hi + 1 (else default) ; table
        let after_hi = code_len(&body) as u16;
        let mut c = vec![
            MIns::Local,
            MIns::Push(lo as i32),
            MIns::Br(3, (3 + 3 + 4 + after_hi as usize) as u16),
            MIns::Local,
            MIns::Push(hi as i32 + 1),
            MIns::Br(0, after_hi),
        ];
        c.extend(body);
        c.extend(def);
        c
    };
    Func { code, data, encoding, lane_bits: 0 }
}

fn lane_bits(ret: u8, vals: &[i32], default: i32) -> u8 {
    match ret {
        IMPORT_RET_BOOL => 1,
        IMPORT_RET_UNIT => 32,
        _ => {
            if (-128..=127).contains(&default) && vals.iter().all(|&v| (-128..=127).contains(&v)) {
                8
            } else {
                16
            }
        }
    }
}

/// Which encoding a per-LED function uses ([`group_module_forced`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Encoding {
    /// The smaller of tree and table (what [`group_module`] does).
    Auto,
    /// Always the binary search tree (when its i32 maths can't overflow).
    Tree,
    /// Always the bounds-checked table.
    Table,
}

/// Build the per-LED function for slot `imp` from its values.
fn led_func(res: &Resolved, f: GroupFn, imp: &ImportInfo, default: i32, force: Encoding) -> Func {
    let vals = res.eval_all(f, &imp.path);
    // UNIT rank info for linear runs.
    let ranks: Option<Vec<Option<(u32, u32)>>> = if imp.ret == IMPORT_RET_UNIT {
        let n = res.led_count as usize;
        let mut r = vec![None; n];
        let fill = |path: &str, r: &mut Vec<Option<(u32, u32)>>| {
            if let Some(g) = res.get(path) {
                let len = g.members.len() as u32;
                for (k, &m) in g.members.iter().enumerate() {
                    r[m as usize] = Some((k as u32, len));
                }
            }
        };
        match f {
            GroupFn::T => fill(&imp.path, &mut r),
            _ => {
                // group_child_t: the first child wins (later children first).
                if let Some(g) = res.get(&imp.path) {
                    for c in g.children.iter().rev() {
                        fill(c, &mut r);
                    }
                }
            }
        }
        Some(r)
    } else {
        None
    };
    let bits = lane_bits(imp.ret, &vals, default);
    let runs = runs_of(&vals, ranks.as_deref());
    // UNIT trees need n <= 32768 so `rank * 65535` can't overflow i32.
    let tree_ok = runs.iter().all(|(_, l)| !matches!(l, Leaf::Unit { n, .. } if *n > 32768));
    let table = table_func(&vals, imp.ret, default);
    let tree = (tree_ok && force != Encoding::Table).then(|| tree_code(&runs));
    // A branch spans at most an i16 (the left subtree): a tree that big is
    // never smaller than the table anyway.
    let best = match tree {
        Some(code) if code_len(&code) <= i16::MAX as usize => {
            let tree = Func { code, data: Vec::new(), encoding: "tree", lane_bits: 0 };
            if force == Encoding::Tree || tree.bytes() <= table.bytes() {
                tree
            } else {
                table
            }
        }
        _ => table,
    };
    Func { lane_bits: bits, ..best }
}

/// Build the group module of `core_fxb` for this fixture's `groups` (None = the
/// fixture has none: every slot empty) on a map of `led_count` LEDs. The module
/// records `groups_hash` (0 = not tied to groups) so the device refuses it after
/// its groups change. Over `max_bytes`, the largest per-LED slot is dropped
/// (empty) with a warning, until it fits. `fxm` is EMPTY when no slot resolved
/// to anything (every slot is at its default: nothing to send).
pub fn group_module(
    core_fxb: &[u8],
    groups: Option<&Groups>,
    led_count: u32,
    groups_hash: u32,
    max_bytes: usize,
) -> Result<ModuleOut, String> {
    group_module_forced(core_fxb, groups, led_count, groups_hash, max_bytes, Encoding::Auto)
}

/// [`group_module`] with the per-LED encoding forced (tests: tree and table
/// must agree LED for LED).
pub fn group_module_forced(
    core_fxb: &[u8],
    groups: Option<&Groups>,
    led_count: u32,
    groups_hash: u32,
    max_bytes: usize,
    force: Encoding,
) -> Result<ModuleOut, String> {
    let imports = imports_of(core_fxb)?;
    let import_hash = crate::fxb_import_hash(core_fxb);
    let mut out = ModuleOut { import_hash, ..Default::default() };
    if imports.is_empty() {
        return Ok(out);
    }
    let res = groups.map(|g| crate::groups::resolve(g, led_count));
    let mut funcs: Vec<Option<Func>> = Vec::new();
    for imp in &imports {
        let sym = imp.sym();
        let f = GroupFn::from_name(&imp.func);
        let exists = res.as_ref().is_some_and(|r| r.exists(&imp.path));
        let (func, state) = match (f, &res) {
            (Some(f), Some(r)) if exists => {
                let default = imp.default_raw();
                let func = if imp.class == IMPORT_FIXTURE_CONST {
                    Func {
                        code: vec![MIns::Push(r.eval(f, &imp.path, 0)), MIns::Ret],
                        data: Vec::new(),
                        encoding: "const",
                        lane_bits: 0,
                    }
                } else {
                    led_func(r, f, imp, default, force)
                };
                (Some(func), "ok")
            }
            _ => {
                if f.is_some() && !out.missing.contains(&imp.path) {
                    out.missing.push(imp.path.clone());
                }
                (None, "missing")
            }
        };
        out.slots.push(SlotOut {
            slot: imp.slot,
            sym,
            state,
            encoding: func.as_ref().map_or("const", |f| f.encoding),
            bytes: func.as_ref().map_or(0, |f| f.bytes()),
            lane_bits: func.as_ref().map_or(0, |f| f.lane_bits),
        });
        funcs.push(func);
    }
    // Fit the cap: drop the largest per-LED slot until the module fits.
    loop {
        // Err(size): a section past its u16 size field (never fits any cap).
        let built = assemble(&funcs, import_hash, groups_hash);
        let size = match &built {
            Ok(b) => b.len(),
            Err(n) => *n,
        };
        if funcs.iter().all(|f| f.is_none()) {
            out.fxm = Vec::new();
            out.module_hash = 0;
            return Ok(out);
        }
        if let Ok(fxm) = built {
            if size <= max_bytes {
                out.module_hash = crate::fnv1a32(&fxm);
                out.fxm = fxm;
                return Ok(out);
            }
        }
        let worst = funcs
            .iter()
            .enumerate()
            .filter(|(i, f)| f.is_some() && imports[*i].class != IMPORT_FIXTURE_CONST)
            .max_by_key(|(_, f)| f.as_ref().map_or(0, |f| f.bytes()))
            .map(|(i, _)| i);
        let Some(i) = worst else {
            // Only constants left and still over: drop everything.
            for (k, f) in funcs.iter_mut().enumerate() {
                if f.take().is_some() {
                    out.slots[k].state = "dropped";
                }
            }
            continue;
        };
        funcs[i] = None;
        let imp = &imports[i];
        out.slots[i].state = "dropped";
        out.warnings.push(format!(
            "group '{}' is too fragmented for {}() on this fixture (module {} B > {} B); it reads as empty there: group fewer, longer LED runs",
            imp.path,
            imp.func,
            size,
            max_bytes
        ));
    }
}

/// Lay out the module: header, slot table, deduplicated const pool, code
/// (functions in slot order), data blobs.
fn assemble(funcs: &[Option<Func>], import_hash: u32, groups_hash: u32) -> Result<Vec<u8>, usize> {
    let mut pool: Vec<i32> = Vec::new();
    for f in funcs.iter().flatten() {
        for c in f.consts() {
            if !pool.contains(&c) {
                pool.push(c);
            }
        }
    }
    let idx = |v: i32| pool.iter().position(|&p| p == v).unwrap_or(0) as u16;
    let mut code: Vec<u8> = Vec::new();
    let mut data: Vec<u8> = Vec::new();
    let mut entries: Vec<(u16, u8)> = Vec::new();
    for f in funcs {
        let Some(f) = f else {
            entries.push((EMPTY_ENTRY, 0));
            continue;
        };
        entries.push((code.len() as u16, f.lane_bits));
        let base = data.len() as u16;
        for i in &f.code {
            match *i {
                MIns::Push(v) => {
                    code.push(mop::PUSH_CONST);
                    code.extend_from_slice(&idx(v).to_le_bytes());
                }
                MIns::Local => code.extend_from_slice(&[mop::LOAD_LOCAL, 0, 1]),
                MIns::AddI => code.push(mop::ADD_I),
                MIns::SubI => code.push(mop::SUB_I),
                MIns::MulI => code.push(mop::MUL_I),
                MIns::DivI => code.push(mop::DIV_I),
                MIns::Br(kind, rel) => {
                    code.push(mop::BR_CMP_I);
                    code.push(kind);
                    code.extend_from_slice(&(rel as i16).to_le_bytes());
                }
                MIns::Ret => code.extend_from_slice(&[mop::RET, 1]),
                MIns::Tab(off, count, enc) => {
                    code.push(mop::LOAD_TAB);
                    code.extend_from_slice(&(base + off).to_le_bytes());
                    code.extend_from_slice(&count.to_le_bytes());
                    code.push(enc);
                }
            }
        }
        data.extend_from_slice(&f.data);
    }
    if pool.len() > u16::MAX as usize || code.len() > u16::MAX as usize || data.len() > u16::MAX as usize {
        return Err(MODULE_HEADER + 4 * funcs.len() + 4 * pool.len() + code.len() + data.len());
    }
    let mut b = Vec::with_capacity(MODULE_HEADER + 4 * funcs.len() + 4 * pool.len() + code.len() + data.len());
    b.extend_from_slice(MODULE_MAGIC);
    b.push(MODULE_VERSION);
    b.push(0);
    b.push(funcs.len() as u8);
    b.push(0);
    b.extend_from_slice(&import_hash.to_le_bytes());
    b.extend_from_slice(&groups_hash.to_le_bytes());
    b.extend_from_slice(&(pool.len() as u16).to_le_bytes());
    b.extend_from_slice(&(code.len() as u16).to_le_bytes());
    b.extend_from_slice(&(data.len() as u16).to_le_bytes());
    b.extend_from_slice(&[0, 0]);
    for (e, bits) in entries {
        b.extend_from_slice(&e.to_le_bytes());
        b.push(bits);
        b.push(0);
    }
    for c in &pool {
        b.extend_from_slice(&c.to_le_bytes());
    }
    b.extend_from_slice(&code);
    b.extend_from_slice(&data);
    Ok(b)
}

/// The groups query `func(path)` for every LED (the editor's preview / tests).
pub fn group_eval(groups: &Groups, led_count: u32, func: &str, path: &str) -> Vec<i32> {
    match GroupFn::from_name(func) {
        Some(f) => crate::groups::resolve(groups, led_count).eval_all(f, path),
        None => vec![0; led_count as usize],
    }
}
