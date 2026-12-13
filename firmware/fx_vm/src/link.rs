//! The FX import linker (LED groups, docs/design/led-groups.md §3).
//!
//! A format-6 core `.fxb` carries an IMPORTS table (an extension block after the
//! wide header): one entry per `CallImport slot`, naming what the slot is
//! (`in_group:tips`, ...), its class (per-LED constant or per-fixture constant),
//! how its raw i32 value decodes onto the stack, and its default. A small
//! per-fixture **module** (`FXM1`) fills the slots with bytecode functions
//! `f(led_id) -> i32`. [`link`] evaluates the module once, at link time, into a
//! **link region** in host memory:
//!
//! * per-fixture constants become one pre-decoded word (CONST);
//! * per-LED constants are baked into packed per-LED **lanes** (LANE: 1, 8, 16
//!   or 32 bits per LED), so a query costs one dispatch plus a lane read;
//! * a per-LED slot whose lane doesn't fit runs the module live (LIVE), and one
//!   that fits nowhere reads its default.
//!
//! The VM reads the region through [`crate::Vm::set_link`]. Nothing here knows
//! about groups: any import whose value depends only on the LED id (or only on
//! the fixture) links the same way.
//!
//! The module ISA is a strict subset of the VM's encoding (i32 only, an 8-deep
//! stack, forward branches only, plus the module-only `LoadTab`), so every call
//! terminates within `code_len` instructions. The interpreter here bounds-checks
//! every read and refuses backward branches at run time too, so evaluating an
//! unvalidated module can't loop, panic or read out of bounds; [`Module::parse`]
//! additionally validates it statically so the host gets a clear error.

use crate::Program;

/// Most imports one core may declare (the `n` byte of the IMPORTS table).
pub const MAX_IMPORTS: usize = 32;

/// Import classes (the IMPORTS entry's `class` byte).
pub mod class {
    /// Depends only on the LED id: constant per map + module (baked into a lane).
    pub const LED_CONST: u8 = 0;
    /// One value per fixture (baked into a constant).
    pub const FIXTURE_CONST: u8 = 1;
}

/// How an import's raw i32 value becomes the VM stack word ([`decode`]).
pub mod ret {
    /// 0 / 1 -> 0.0 / 1.0.
    pub const BOOL: u8 = 0;
    /// An int: the i32 bits ride in the f32 slot (like `GraphQuery`).
    pub const INT: u8 = 1;
    /// A 0..1 float from q = 0..65535: q / 65535.
    pub const UNIT: u8 = 2;
}

/// The IMPORTS extension tag.
pub const TAG_IMPORTS: u8 = 0x01;
pub const MODULE_MAGIC: [u8; 4] = *b"FXM1";
pub const MODULE_VERSION: u8 = 1;
/// Module header bytes (before the slot table).
pub const MODULE_HEADER: usize = 24;
/// A module slot entry meaning "no function: the core's default".
pub const EMPTY_ENTRY: u16 = 0xFFFF;
/// The module operand stack depth.
pub const MODULE_STACK: usize = 8;

/// Module opcodes (the same bytes as the VM's for the shared ones).
pub mod mop {
    pub const PUSH_CONST: u8 = 0x00;
    pub const LOAD_LOCAL: u8 = 0x04;
    pub const ADD_I: u8 = 0x23;
    pub const SUB_I: u8 = 0x24;
    pub const MUL_I: u8 = 0x25;
    pub const DIV_I: u8 = 0x26;
    pub const JMP: u8 = 0x1B;
    pub const BR_CMP_I: u8 = 0x68;
    pub const RET: u8 = 0x21;
    /// Module-only: `u16 off, u16 count, u8 enc`; pop i, push table[i] (0 outside).
    pub const LOAD_TAB: u8 = 0xF0;
}

/// `LoadTab` element encodings.
pub mod tab {
    pub const BIT: u8 = 0;
    pub const I8: u8 = 1;
    pub const I16: u8 = 2;
    pub const U16: u8 = 3;
}

/// One IMPORTS entry of a core.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Import<'a> {
    pub class: u8,
    pub ret: u8,
    /// The raw value when unbound / empty (BOOL 0|1, INT value, UNIT q).
    pub default: i32,
    /// ASCII `"<function>:<argument>"`.
    pub sym: &'a [u8],
}

/// FNV-1a 32 (offset 0x811c9dc5, prime 0x01000193), as `Program::layout_hash`.
pub fn fnv1a32(b: &[u8]) -> u32 {
    let mut h: u32 = 0x811c_9dc5;
    for &x in b {
        h = (h ^ x as u32).wrapping_mul(0x0100_0193);
    }
    h
}

/// The stack word an import's raw value `v` becomes (identical on every path:
/// lanes, live, the wasm preview and the host).
#[inline]
pub fn decode(ret: u8, v: i32) -> f32 {
    match ret {
        ret::BOOL => {
            if v != 0 {
                1.0
            } else {
                0.0
            }
        }
        ret::UNIT => (v.clamp(0, 65535) as f32) / 65535.0,
        _ => f32::from_bits(v as u32),
    }
}

#[inline]
fn rd16(b: &[u8], o: usize) -> Option<u16> {
    Some(u16::from_le_bytes([*b.get(o)?, *b.get(o + 1)?]))
}

#[inline]
fn rd32(b: &[u8], o: usize) -> Option<u32> {
    Some(u32::from_le_bytes([*b.get(o)?, *b.get(o + 1)?, *b.get(o + 2)?, *b.get(o + 3)?]))
}

/// The IMPORTS table value, if `ext` (a format-6 extension block) holds a
/// well-formed one (else None: the core is treated as having no imports).
pub(crate) fn imports_value(ext: &[u8]) -> Option<&[u8]> {
    let mut o = 0;
    while o + 3 <= ext.len() {
        let tag = ext[o];
        let len = rd16(ext, o + 1)? as usize;
        let v = ext.get(o + 3..o + 3 + len)?;
        if tag == TAG_IMPORTS {
            return imports_valid(v).then_some(v);
        }
        o += 3 + len;
    }
    None
}

fn imports_valid(v: &[u8]) -> bool {
    let Some(&n) = v.first() else { return false };
    if n == 0 || n as usize > MAX_IMPORTS {
        return false;
    }
    let mut o = 1;
    for _ in 0..n {
        // class, ret, default(4), sym_len, sym
        let Some(h) = v.get(o..o + 7) else { return false };
        if h[0] > class::FIXTURE_CONST || h[1] > ret::UNIT || h[6] == 0 || h[6] > 64 {
            return false;
        }
        o += 7 + h[6] as usize;
        if o > v.len() {
            return false;
        }
    }
    o == v.len()
}

/// Entry `slot` of a validated IMPORTS value.
pub(crate) fn import_at(v: &[u8], slot: u8) -> Option<Import<'_>> {
    if slot >= *v.first()? {
        return None;
    }
    let mut o = 1;
    for i in 0..=slot {
        let h = v.get(o..o + 7)?;
        let sl = h[6] as usize;
        if i == slot {
            return Some(Import {
                class: h[0],
                ret: h[1],
                default: i32::from_le_bytes([h[2], h[3], h[4], h[5]]),
                sym: v.get(o + 7..o + 7 + sl)?,
            });
        }
        o += 7 + sl;
    }
    None
}

impl<'a> Program<'a> {
    /// Imports the core declares (0 when it has no IMPORTS extension).
    pub fn n_imports(&self) -> u8 {
        imports_value(self.ext).map_or(0, |v| v[0])
    }

    /// Import `slot`'s entry.
    pub fn import(&self, slot: u8) -> Option<Import<'a>> {
        import_at(imports_value(self.ext)?, slot)
    }

    /// FNV-1a over the IMPORTS value (1 if that is 0); 0 when there are none.
    /// Modules are keyed by it, not by the whole core.
    pub fn import_hash(&self) -> u32 {
        match imports_value(self.ext) {
            Some(v) => match fnv1a32(v) {
                0 => 1,
                h => h,
            },
            None => 0,
        }
    }

    /// The raw extension block (format 6+; empty before).
    pub fn ext(&self) -> &'a [u8] {
        self.ext
    }

    /// Slot `slot`'s default as a stack word (0.0 for an unknown slot).
    #[cold]
    #[inline(never)]
    pub fn import_default_word(&self, slot: u8) -> f32 {
        self.import(slot).map_or(0.0, |i| decode(i.ret, i.default))
    }
}

// --- modules -------------------------------------------------------------------

/// Why a module was refused.
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum ModErr {
    TooShort,
    BadMagic,
    BadVersion,
    BadHeader,
    BadSlot,
    BadCode,
    BadData,
}

/// A module's sections, located from its header (sizes checked, code not).
#[derive(Clone, Copy)]
struct ModView<'a> {
    n_slots: u8,
    slots: &'a [u8],
    consts: &'a [u8],
    code: &'a [u8],
    data: &'a [u8],
}

fn mod_view(buf: &[u8]) -> Result<ModView<'_>, ModErr> {
    if buf.len() < MODULE_HEADER {
        return Err(ModErr::TooShort);
    }
    if buf[0..4] != MODULE_MAGIC {
        return Err(ModErr::BadMagic);
    }
    if buf[4] != MODULE_VERSION {
        return Err(ModErr::BadVersion);
    }
    if buf[5] != 0 || buf[7] != 0 || buf[22] != 0 || buf[23] != 0 {
        return Err(ModErr::BadHeader);
    }
    let n_slots = buf[6];
    let n_consts = u16::from_le_bytes([buf[16], buf[17]]) as usize;
    let code_len = u16::from_le_bytes([buf[18], buf[19]]) as usize;
    let data_len = u16::from_le_bytes([buf[20], buf[21]]) as usize;
    let s = MODULE_HEADER;
    let c = s + 4 * n_slots as usize;
    let k = c + 4 * n_consts;
    let d = k + code_len;
    let end = d + data_len;
    if end != buf.len() {
        return Err(if end > buf.len() { ModErr::TooShort } else { ModErr::BadHeader });
    }
    Ok(ModView { n_slots, slots: &buf[s..c], consts: &buf[c..k], code: &buf[k..d], data: &buf[d..end] })
}

/// Bytes of a `LoadTab` table of `count` elements in encoding `enc`.
fn tab_bytes(enc: u8, count: usize) -> Option<usize> {
    Some(match enc {
        tab::BIT => count.div_ceil(8),
        tab::I8 => count,
        tab::I16 | tab::U16 => 2 * count,
        _ => return None,
    })
}

/// Length of the module instruction at `pc` (None = unknown opcode).
fn mop_len(op: u8) -> Option<usize> {
    Some(match op {
        mop::PUSH_CONST => 3,
        mop::LOAD_LOCAL => 3,
        mop::ADD_I | mop::SUB_I | mop::MUL_I | mop::DIV_I => 1,
        mop::JMP => 3,
        mop::BR_CMP_I => 4,
        mop::RET => 2,
        mop::LOAD_TAB => 6,
        _ => return None,
    })
}

/// Static validation of the code section (see the module docs). Linear: the
/// forward branch targets still ahead are kept in a small sorted set (a tree's
/// pending targets are its depth); one that overflows it is checked directly.
fn validate_code(v: &ModView) -> Result<(), ModErr> {
    const PENDING: usize = 32;
    let code = v.code;
    let n_consts = v.consts.len() / 4;
    let mut pend = [0usize; PENDING]; // ascending
    let mut np = 0usize;
    let mut pc = 0;
    while pc < code.len() {
        // Targets at or before this instruction start must land exactly on it.
        while np > 0 && pend[0] <= pc {
            if pend[0] != pc {
                return Err(ModErr::BadCode);
            }
            pend.copy_within(1..np, 0);
            np -= 1;
        }
        let op = code[pc];
        let len = mop_len(op).ok_or(ModErr::BadCode)?;
        if pc + len > code.len() {
            return Err(ModErr::BadCode);
        }
        let b = |k: usize| code[pc + 1 + k];
        let u = |k: usize| u16::from_le_bytes([b(k), b(k + 1)]);
        match op {
            mop::PUSH_CONST if u(0) as usize >= n_consts => return Err(ModErr::BadCode),
            mop::LOAD_LOCAL if b(0) != 0 || b(1) != 1 => return Err(ModErr::BadCode),
            mop::RET if b(0) != 1 => return Err(ModErr::BadCode),
            mop::BR_CMP_I if b(0) > 5 => return Err(ModErr::BadCode),
            mop::LOAD_TAB => {
                let bytes = tab_bytes(b(4), u(2) as usize).ok_or(ModErr::BadCode)?;
                if u(0) as usize + bytes > v.data.len() {
                    return Err(ModErr::BadData);
                }
            }
            _ => {}
        }
        if op == mop::JMP || op == mop::BR_CMP_I {
            let rel = i16::from_le_bytes([code[pc + len - 2], code[pc + len - 1]]);
            if rel < 0 {
                return Err(ModErr::BadCode);
            }
            let t = pc + len + rel as usize;
            if t > code.len() {
                return Err(ModErr::BadCode);
            }
            if t < code.len() && t > pc + len {
                if np < PENDING {
                    let at = pend[..np].partition_point(|&x| x < t);
                    if pend.get(at) != Some(&t) || at >= np {
                        pend.copy_within(at..np, at + 1);
                        pend[at] = t;
                        np += 1;
                    }
                } else if !is_boundary(code, t) {
                    return Err(ModErr::BadCode);
                }
            }
        }
        pc += len;
    }
    // Targets past the last instruction start (inside it) are bad; == len is ok.
    if np > 0 {
        return Err(ModErr::BadCode);
    }
    Ok(())
}

/// Whether `t` starts an instruction (code already decodes linearly).
fn is_boundary(code: &[u8], t: usize) -> bool {
    let mut pc = 0;
    while pc < t {
        match mop_len(code[pc]) {
            Some(l) => pc += l,
            None => return false,
        }
    }
    pc == t
}

/// Run the module function at `entry` for `led` (bounds-checked; forward-only
/// branches enforced at run time). None on any fault.
fn mod_eval(v: &ModView, entry: usize, led: i32) -> Option<i32> {
    let code = v.code;
    let mut st = [0i32; MODULE_STACK];
    let mut sp = 0usize;
    let mut pc = entry;
    macro_rules! push {
        ($x:expr) => {{
            if sp == MODULE_STACK {
                return None;
            }
            st[sp] = $x;
            sp += 1;
        }};
    }
    macro_rules! pop {
        () => {{
            if sp == 0 {
                return None;
            }
            sp -= 1;
            st[sp]
        }};
    }
    loop {
        let op = *code.get(pc)?;
        pc += 1;
        match op {
            mop::PUSH_CONST => {
                let i = rd16(code, pc)? as usize;
                pc += 2;
                push!(rd32(v.consts, i * 4)? as i32);
            }
            mop::LOAD_LOCAL => {
                if rd16(code, pc)? != 0x0100 {
                    return None;
                }
                pc += 2;
                push!(led);
            }
            mop::ADD_I | mop::SUB_I | mop::MUL_I | mop::DIV_I => {
                let b = pop!();
                let a = pop!();
                push!(match op {
                    mop::ADD_I => a.wrapping_add(b),
                    mop::SUB_I => a.wrapping_sub(b),
                    mop::MUL_I => a.wrapping_mul(b),
                    _ if b == 0 => 0,
                    _ => a.wrapping_div(b),
                });
            }
            mop::JMP => {
                let rel = rd16(code, pc)? as i16;
                pc += 2;
                if rel < 0 {
                    return None;
                }
                pc += rel as usize;
            }
            mop::BR_CMP_I => {
                let kind = *code.get(pc)?;
                let rel = rd16(code, pc + 1)? as i16;
                pc += 3;
                if rel < 0 {
                    return None;
                }
                let b = pop!();
                let a = pop!();
                let t = match kind {
                    0 => a < b,
                    1 => a <= b,
                    2 => a > b,
                    3 => a >= b,
                    4 => a == b,
                    5 => a != b,
                    _ => return None,
                };
                if !t {
                    pc += rel as usize;
                }
            }
            mop::RET => {
                if *code.get(pc)? != 1 {
                    return None;
                }
                return Some(pop!());
            }
            mop::LOAD_TAB => {
                let off = rd16(code, pc)? as usize;
                let count = rd16(code, pc + 2)? as i32;
                let enc = *code.get(pc + 4)?;
                pc += 5;
                let i = pop!();
                if i < 0 || i >= count {
                    push!(0);
                    continue;
                }
                let i = i as usize;
                let d = v.data;
                push!(match enc {
                    tab::BIT => ((*d.get(off + i / 8)? >> (i % 8)) & 1) as i32,
                    tab::I8 => *d.get(off + i)? as i8 as i32,
                    tab::I16 => rd16(d, off + 2 * i)? as i16 as i32,
                    tab::U16 => rd16(d, off + 2 * i)? as i32,
                    _ => return None,
                });
            }
            _ => return None,
        }
    }
}

/// What [`mod_trace`] learned from one evaluation, for the lane bake: the value, whether
/// it depends on the LED id, the end (exclusive) of the ids that take the same path through
/// the code, and where that path's last branch left off (`resume`, entered with an empty
/// stack) so the other ids of the run only evaluate the rest.
struct Trace {
    value: i32,
    dep: bool,
    end: i64,
    resume: Option<usize>,
}

/// Operand provenance in [`mod_trace`]: a constant, exactly the LED id, or anything that
/// depends on the id.
const P_CONST: u8 = 0;
const P_LED: u8 = 1;
const P_DEP: u8 = 2;

/// [`mod_eval`], also tracking which ids share this id's path (see [`Trace`]). A branch
/// that compares the id itself with a constant bounds the run; any other branch on an
/// id-dependent value ends it at this id. Same value as `mod_eval` (same code, same faults).
fn mod_trace(v: &ModView, entry: usize, led: i32) -> Option<Trace> {
    let code = v.code;
    let mut st = [0i32; MODULE_STACK];
    let mut pv = [P_CONST; MODULE_STACK];
    let mut sp = 0usize;
    let mut pc = entry;
    let me = led as i64;
    let mut end = i64::MAX;
    let mut resume = Some(entry);
    macro_rules! push {
        ($x:expr, $p:expr) => {{
            if sp == MODULE_STACK {
                return None;
            }
            st[sp] = $x;
            pv[sp] = $p;
            sp += 1;
        }};
    }
    macro_rules! pop {
        () => {{
            if sp == 0 {
                return None;
            }
            sp -= 1;
            (st[sp], pv[sp])
        }};
    }
    loop {
        let op = *code.get(pc)?;
        pc += 1;
        match op {
            mop::PUSH_CONST => {
                let i = rd16(code, pc)? as usize;
                pc += 2;
                push!(rd32(v.consts, i * 4)? as i32, P_CONST);
            }
            mop::LOAD_LOCAL => {
                if rd16(code, pc)? != 0x0100 {
                    return None;
                }
                pc += 2;
                push!(led, P_LED);
            }
            mop::ADD_I | mop::SUB_I | mop::MUL_I | mop::DIV_I => {
                let (b, pb) = pop!();
                let (a, pa) = pop!();
                let p = if pa == P_CONST && pb == P_CONST { P_CONST } else { P_DEP };
                push!(
                    match op {
                        mop::ADD_I => a.wrapping_add(b),
                        mop::SUB_I => a.wrapping_sub(b),
                        mop::MUL_I => a.wrapping_mul(b),
                        _ if b == 0 => 0,
                        _ => a.wrapping_div(b),
                    },
                    p
                );
            }
            mop::JMP => {
                let rel = rd16(code, pc)? as i16;
                pc += 2;
                if rel < 0 {
                    return None;
                }
                pc += rel as usize;
            }
            mop::BR_CMP_I => {
                let kind = *code.get(pc)?;
                let rel = rd16(code, pc + 1)? as i16;
                pc += 3;
                if rel < 0 {
                    return None;
                }
                let (b, pb) = pop!();
                let (a, pa) = pop!();
                let t = match kind {
                    0 => a < b,
                    1 => a <= b,
                    2 => a > b,
                    3 => a >= b,
                    4 => a == b,
                    5 => a != b,
                    _ => return None,
                };
                // The larger ids that keep this outcome: `id OP c` with the id itself.
                let c = b as i64;
                let keep = match (pa, pb) {
                    (P_CONST, P_CONST) => i64::MAX,
                    (P_LED, P_CONST) => match (kind, t) {
                        (0, true) | (3, false) => c,
                        (1, true) | (2, false) => c + 1,
                        (4, false) | (5, true) if me < c => c,
                        (4, false) | (5, true) => i64::MAX,
                        (4, true) | (5, false) => me + 1,
                        _ => i64::MAX,
                    },
                    _ => me + 1,
                };
                end = end.min(keep);
                if !t {
                    pc += rel as usize;
                }
                resume = (sp == 0).then_some(pc);
            }
            mop::RET => {
                if *code.get(pc)? != 1 {
                    return None;
                }
                let (x, p) = pop!();
                return Some(Trace { value: x, dep: p != P_CONST, end: end.max(me + 1), resume });
            }
            mop::LOAD_TAB => {
                let off = rd16(code, pc)? as usize;
                let count = rd16(code, pc + 2)? as i32;
                let enc = *code.get(pc + 4)?;
                pc += 5;
                let (i, p) = pop!();
                let p = if p == P_CONST { P_CONST } else { P_DEP };
                if i < 0 || i >= count {
                    push!(0, p);
                    continue;
                }
                let i = i as usize;
                let d = v.data;
                push!(
                    match enc {
                        tab::BIT => ((*d.get(off + i / 8)? >> (i % 8)) & 1) as i32,
                        tab::I8 => *d.get(off + i)? as i8 as i32,
                        tab::I16 => rd16(d, off + 2 * i)? as i16 as i32,
                        tab::U16 => rd16(d, off + 2 * i)? as i32,
                        _ => return None,
                    },
                    p
                );
            }
            _ => return None,
        }
    }
}

/// Run slot `slot` of the (raw) module bytes `buf` for `led`; None for an empty
/// slot or a fault. Used by the VM's LIVE path on the region's module copy.
#[inline(never)]
pub(crate) fn eval_raw(buf: &[u8], entry: u16, led: u32) -> Option<i32> {
    let v = mod_view(buf).ok()?;
    if entry == EMPTY_ENTRY {
        return None;
    }
    mod_eval(&v, entry as usize, led as i32)
}

/// A parsed, statically validated group module (borrows its bytes).
#[derive(Clone, Copy)]
pub struct Module<'a> {
    buf: &'a [u8],
    v: ModView<'a>,
}

impl<'a> Module<'a> {
    /// Parse + validate (header, sizes, slot entries, code, tables).
    pub fn parse(buf: &'a [u8]) -> Result<Module<'a>, ModErr> {
        let v = mod_view(buf)?;
        validate_code(&v)?;
        for i in 0..v.n_slots as usize {
            let e = u16::from_le_bytes([v.slots[4 * i], v.slots[4 * i + 1]]);
            let bits = v.slots[4 * i + 2];
            if v.slots[4 * i + 3] != 0 || !matches!(bits, 0 | 1 | 8 | 16 | 32) {
                return Err(ModErr::BadSlot);
            }
            if e != EMPTY_ENTRY && ((e as usize) >= v.code.len() || !is_boundary(v.code, e as usize)) {
                return Err(ModErr::BadSlot);
            }
        }
        Ok(Module { buf, v })
    }

    pub fn bytes(&self) -> &'a [u8] {
        self.buf
    }
    pub fn n_slots(&self) -> u8 {
        self.v.n_slots
    }
    pub fn import_hash(&self) -> u32 {
        u32::from_le_bytes([self.buf[8], self.buf[9], self.buf[10], self.buf[11]])
    }
    pub fn groups_hash(&self) -> u32 {
        u32::from_le_bytes([self.buf[12], self.buf[13], self.buf[14], self.buf[15]])
    }
    /// `(entry, lane_bits)`; entry 0xFFFF = empty.
    pub fn slot(&self, i: u8) -> Option<(u16, u8)> {
        if i >= self.v.n_slots {
            return None;
        }
        let s = &self.v.slots[4 * i as usize..];
        Some((u16::from_le_bytes([s[0], s[1]]), s[2]))
    }
    /// Slot `slot`'s value for `led_id` (None: empty slot or a runtime fault).
    pub fn eval(&self, slot: u8, led_id: u32) -> Option<i32> {
        let (e, _) = self.slot(slot)?;
        if e == EMPTY_ENTRY {
            return None;
        }
        mod_eval(&self.v, e as usize, led_id as i32)
    }
}

// --- linking -------------------------------------------------------------------

/// How a deck's core is linked (== the proto's FxLinkState).
#[repr(u8)]
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum LinkState {
    None = 0,
    Ok = 1,
    NoModule = 2,
    Partial = 3,
    Stale = 4,
}

/// What [`link`] did.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct LinkReport {
    /// A [`LinkState`] as u8.
    pub state: u8,
    pub consts: u8,
    pub lanes: u8,
    pub live: u8,
    /// Slots at their default (empty module slots + slots that fit nowhere).
    pub empty: u8,
    /// Bytes of `mem` the region uses (0 = nothing written; don't bind).
    pub bytes: usize,
    pub module_resident: bool,
}

/// Slot binding modes in the link region.
pub mod mode {
    pub const DEFAULT: u8 = 0;
    pub const CONST: u8 = 1;
    pub const LANE: u8 = 2;
    pub const LIVE: u8 = 3;
}

/// Link region header bytes; then 8 bytes per slot.
pub const REGION_HEADER: usize = 8;
pub const SLOT_BIND: usize = 8;

#[inline]
fn align4(x: usize) -> usize {
    (x + 3) & !3
}

/// Bytes of a lane of `bits` per LED for `leds` LEDs.
#[inline]
fn lane_bytes(bits: u8, leds: usize) -> usize {
    match bits {
        1 => leds.div_ceil(8),
        8 => leds,
        16 => 2 * leds,
        _ => 4 * leds,
    }
}

/// The lane width a slot of return type `ret` takes, given the module's hint.
fn lane_bits_for(ret: u8, hint: Option<u8>) -> u8 {
    match ret {
        ret::BOOL => 1,
        ret::UNIT => 32,
        _ => match hint {
            Some(8) => 8,
            Some(32) => 32,
            _ => 16,
        },
    }
}

/// Whether the module `m` may bind to `prog` under the device's groups hash.
fn module_matches(prog: &Program, m: &Module, groups_hash: u32) -> bool {
    m.import_hash() == prog.import_hash()
        && m.n_slots() == prog.n_imports()
        && (m.groups_hash() == 0 || m.groups_hash() == groups_hash)
}

/// Bytes `link` needs to bind every LED_CONST slot as a lane (worst case INT =
/// 16 bits when `module` is None) plus the region header and slot table. Deck
/// reservations use it.
pub fn link_bytes_all_lanes(prog: &Program, module: Option<&Module>, leds: usize) -> usize {
    let n = prog.n_imports();
    if n == 0 {
        return 0;
    }
    let mut b = REGION_HEADER + SLOT_BIND * n as usize;
    for s in 0..n {
        let Some(imp) = prog.import(s) else { continue };
        if imp.class != class::LED_CONST {
            continue;
        }
        let hint = match module {
            Some(m) => match m.slot(s) {
                Some((EMPTY_ENTRY, _)) | None => continue,
                Some((_, bits)) => Some(bits),
            },
            None => None,
        };
        b = align4(b) + lane_bytes(lane_bits_for(imp.ret, hint), leds);
    }
    align4(b)
}

fn put_bind(mem: &mut [u8], slot: u8, mode: u8, ret: u8, bits: u8, word: u32) {
    let o = REGION_HEADER + SLOT_BIND * slot as usize;
    mem[o] = mode;
    mem[o + 1] = ret;
    mem[o + 2] = bits;
    mem[o + 3] = 0;
    mem[o + 4..o + 8].copy_from_slice(&word.to_le_bytes());
}

/// Write `v` for LED `id` into a `bits` lane. False when an INT value doesn't fit.
#[inline(always)]
fn put_lane(lane: &mut [u8], bits: u8, ret: u8, id: usize, v: i32) -> bool {
    match bits {
        1 => {
            if v != 0 {
                lane[id / 8] |= 1 << (id % 8);
            }
        }
        8 => {
            if v < i8::MIN as i32 || v > i8::MAX as i32 {
                return false;
            }
            lane[id] = v as i8 as u8;
        }
        16 => {
            if v < i16::MIN as i32 || v > i16::MAX as i32 {
                return false;
            }
            lane[2 * id..2 * id + 2].copy_from_slice(&(v as i16).to_le_bytes());
        }
        _ => lane[4 * id..4 * id + 4].copy_from_slice(&decode(ret, v).to_bits().to_le_bytes()),
    }
    true
}

/// Bake slot `slot` of `m` into a `bits` lane at `lane` (exactly
/// `lane_bytes(bits, leds)` long). Returns false when an INT value doesn't fit
/// the width (the caller widens and retries).
///
/// By runs, not LED by LED: one traced evaluation finds the ids that take the same path
/// through the module ([`mod_trace`]); a constant result fills the run, an id-dependent
/// one (a `group_t` ramp, a table lookup) evaluates only the code after the path's last
/// branch for the rest of it. The values are exactly `m.eval(slot, id)`'s (or the
/// default where that is None).
fn bake_lane(m: &Module, slot: u8, imp: &Import, bits: u8, leds: usize, lane: &mut [u8]) -> bool {
    if bits == 1 {
        lane.fill(0);
    }
    let entry = match m.slot(slot) {
        Some((e, _)) if e != EMPTY_ENTRY => e as usize,
        _ => {
            for id in 0..leds {
                if !put_lane(lane, bits, imp.ret, id, imp.default) {
                    return false;
                }
            }
            return true;
        }
    };
    let mut id = 0usize;
    while id < leds {
        let Some(t) = mod_trace(&m.v, entry, id as i32) else {
            if !put_lane(lane, bits, imp.ret, id, imp.default) {
                return false;
            }
            id += 1;
            continue;
        };
        let end = (t.end.min(leds as i64) as usize).max(id + 1);
        if !put_lane(lane, bits, imp.ret, id, t.value) {
            return false;
        }
        match (t.dep, t.resume) {
            (false, _) => {
                for j in id + 1..end {
                    put_lane(lane, bits, imp.ret, j, t.value);
                }
            }
            (true, Some(pc)) => {
                for j in id + 1..end {
                    let v = mod_eval(&m.v, pc, j as i32).unwrap_or(imp.default);
                    if !put_lane(lane, bits, imp.ret, j, v) {
                        return false;
                    }
                }
            }
            (true, None) => {
                for j in id + 1..end {
                    let v = mod_eval(&m.v, entry, j as i32).unwrap_or(imp.default);
                    if !put_lane(lane, bits, imp.ret, j, v) {
                        return false;
                    }
                }
            }
        }
        id = end;
    }
    true
}

/// Bake `module` for `prog` into `mem` (the link region, see
/// docs/design/led-groups.md §3.6) for LEDs `0..leds`. `groups_hash` is the
/// device's current groups hash: a module with a nonzero groups_hash that
/// differs is not bound (state NoModule; the host gets `stale_module` on
/// submit). Never panics, never writes past `mem`. Slots that fit nowhere stay
/// at their default (state Partial). Bind the result with [`crate::Vm::set_link`]
/// (`&mem[..report.bytes]`) unless `bytes` is 0.
///
/// Allocation order: header + slot table; FIXTURE_CONST slots become CONST;
/// LED_CONST slots in slot order become LANE while their lane fits; if any is
/// left and the module fits, it is copied and those slots run LIVE; the rest
/// stay DEFAULT (Partial). Empty module slots are DEFAULT and don't make the
/// state Partial (a missing group is OK).
pub fn link(prog: &Program, module: Option<&Module>, leds: usize, groups_hash: u32, mem: &mut [u8]) -> LinkReport {
    link_forced(prog, module, leds, groups_hash, mem, FORCE_AUTO)
}

/// [`link`]'s normal allocation.
pub const FORCE_AUTO: u8 = 0;
/// Test hook: no lanes, every bound per-LED slot runs the module LIVE.
pub const FORCE_LIVE: u8 = 1;
/// Test hook: bind nothing (every slot at its default, state NoModule).
pub const FORCE_DEFAULT: u8 = 2;

/// [`link`] with a test/preview hook (`force`: [`FORCE_AUTO`], [`FORCE_LIVE`]
/// or [`FORCE_DEFAULT`]), so the slow paths can be checked bit for bit against
/// the lanes.
pub fn link_forced(
    prog: &Program,
    module: Option<&Module>,
    leds: usize,
    groups_hash: u32,
    mem: &mut [u8],
    force: u8,
) -> LinkReport {
    let module = if force == FORCE_DEFAULT { None } else { module };
    let n = prog.n_imports();
    let mut r = LinkReport { state: LinkState::None as u8, ..Default::default() };
    if n == 0 {
        return r;
    }
    let module = module.filter(|m| module_matches(prog, m, groups_hash));
    let hdr = REGION_HEADER + SLOT_BIND * n as usize;
    if mem.len() < hdr {
        // Nothing fits: the VM reads every slot's default from the core.
        r.state = if module.is_some() { LinkState::Partial } else { LinkState::NoModule } as u8;
        r.empty = n;
        return r;
    }
    let leds = leds.min(u16::MAX as usize);
    mem[..hdr].fill(0);
    mem[0] = n;
    mem[6..8].copy_from_slice(&(leds as u16).to_le_bytes());
    // Every slot starts at its default.
    let mut imps: [Option<Import>; MAX_IMPORTS] = [None; MAX_IMPORTS];
    for s in 0..n {
        imps[s as usize] = prog.import(s);
        let (ret, w) = imps[s as usize].map_or((ret::INT, 0), |i| (i.ret, decode(i.ret, i.default).to_bits()));
        put_bind(mem, s, mode::DEFAULT, ret, 0, w);
    }
    r.bytes = hdr;
    let Some(m) = module else {
        r.state = LinkState::NoModule as u8;
        r.empty = n;
        mem[1] = r.state;
        return r;
    };
    let mut cur = hdr;
    let mut partial = false;
    let mut pending: [bool; MAX_IMPORTS] = [false; MAX_IMPORTS];
    // Per-fixture constants.
    for s in 0..n {
        let Some(imp) = imps[s as usize] else { continue };
        if imp.class != class::FIXTURE_CONST {
            continue;
        }
        match m.eval(s, 0) {
            Some(v) => {
                put_bind(mem, s, mode::CONST, imp.ret, 0, decode(imp.ret, v).to_bits());
                r.consts += 1;
            }
            None => r.empty += 1,
        }
    }
    // Per-LED constants: lanes, in slot order, while they fit.
    for s in 0..n {
        let Some(imp) = imps[s as usize] else { continue };
        if imp.class != class::LED_CONST {
            continue;
        }
        let Some((entry, hint)) = m.slot(s) else { continue };
        if entry == EMPTY_ENTRY {
            r.empty += 1;
            continue;
        }
        let mut bits = lane_bits_for(imp.ret, Some(hint));
        let mut placed = false;
        while force != FORCE_LIVE {
            let off = align4(cur);
            let len = lane_bytes(bits, leds);
            if off + len > mem.len() {
                break;
            }
            if bake_lane(m, s, &imp, bits, leds, &mut mem[off..off + len]) {
                put_bind(mem, s, mode::LANE, imp.ret, bits, off as u32);
                cur = off + len;
                r.lanes += 1;
                placed = true;
                break;
            }
            // An INT value outside the width: widen (8 -> 16 -> 32).
            bits = if bits == 8 { 16 } else { 32 };
        }
        if !placed {
            pending[s as usize] = true;
        }
    }
    // Leftovers run the module live if it fits.
    if pending.iter().any(|&p| p) {
        let mb = m.bytes();
        let off = align4(cur);
        if off + mb.len() <= mem.len() && mb.len() <= u16::MAX as usize && off <= u16::MAX as usize {
            mem[off..off + mb.len()].copy_from_slice(mb);
            mem[2..4].copy_from_slice(&(off as u16).to_le_bytes());
            mem[4..6].copy_from_slice(&(mb.len() as u16).to_le_bytes());
            cur = off + mb.len();
            r.module_resident = true;
            for s in 0..n {
                if pending[s as usize] {
                    let imp = imps[s as usize].unwrap_or(Import { class: 0, ret: 0, default: 0, sym: &[] });
                    let entry = m.slot(s).map_or(EMPTY_ENTRY, |e| e.0);
                    put_bind(mem, s, mode::LIVE, imp.ret, 0, entry as u32);
                    r.live += 1;
                }
            }
        } else {
            for &p in pending.iter().take(n as usize) {
                if p {
                    r.empty += 1;
                    partial = true;
                }
            }
        }
    }
    r.bytes = align4(cur).min(mem.len());
    r.state = if partial { LinkState::Partial } else { LinkState::Ok } as u8;
    mem[1] = r.state;
    r
}

/// A bound link region's slot `slot` for LED `idx` as a stack word, or None
/// (the caller then reads the core's default). The VM's `CallImport` path.
#[inline(always)]
pub(crate) fn region_word(mem: &[u8], slot: u8, idx: u32) -> Option<f32> {
    let n = *mem.first()?;
    if slot >= n {
        return None;
    }
    let o = REGION_HEADER + SLOT_BIND * slot as usize;
    let b = mem.get(o..o + SLOT_BIND)?;
    let word = u32::from_le_bytes([b[4], b[5], b[6], b[7]]);
    match b[0] {
        mode::DEFAULT | mode::CONST => Some(f32::from_bits(word)),
        mode::LANE => {
            let leds = u16::from_le_bytes([mem[6], mem[7]]) as u32;
            if idx >= leds {
                return None;
            }
            let lane = word as usize;
            let i = idx as usize;
            Some(match b[2] {
                1 => {
                    if *mem.get(lane + i / 8)? & (1 << (i % 8)) != 0 {
                        1.0
                    } else {
                        0.0
                    }
                }
                8 => f32::from_bits(*mem.get(lane + i)? as i8 as i32 as u32),
                16 => f32::from_bits(rd16(mem, lane + 2 * i)? as i16 as i32 as u32),
                _ => f32::from_bits(rd32(mem, lane + 4 * i)?),
            })
        }
        mode::LIVE => live_word(mem, b[1], word as u16, idx),
        _ => None,
    }
}

#[cold]
#[inline(never)]
fn live_word(mem: &[u8], ret: u8, entry: u16, idx: u32) -> Option<f32> {
    let off = rd16(mem, 2)? as usize;
    let len = rd16(mem, 4)? as usize;
    let v = eval_raw(mem.get(off..off + len)?, entry, idx)?;
    Some(decode(ret, v))
}

/// What `CallImport slot` pushes for LED `idx` with `mem` bound as the link
/// region (empty = unbound): the region's word, else the core's default. For
/// tests, the debugger and hosts that inspect a region.
pub fn read_slot(prog: &Program, mem: &[u8], slot: u8, idx: u32) -> f32 {
    let w = if region_ok(mem) { region_word(mem, slot, idx) } else { None };
    w.unwrap_or_else(|| prog.import_default_word(slot))
}

/// Whether `mem` is a plausible link region (header + slot table present).
pub(crate) fn region_ok(mem: &[u8]) -> bool {
    match mem.first() {
        Some(&n) => n > 0 && mem.len() >= REGION_HEADER + SLOT_BIND * n as usize,
        None => false,
    }
}
