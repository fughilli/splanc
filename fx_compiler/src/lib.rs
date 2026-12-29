//! Effects compiler (docs/design/effects-compiler.md): a GLSL-ish shader source
//! → `.fxb` bytecode + a uniform manifest, for the effects VM (fx_vm). Runs on
//! the host (tests) and in the browser as wasm. A compact single-pass
//! type-checking codegen over a recursive-descent parse — enough for the
//! hybrid update()/shade() model, uniforms with ranges, scalar/vector math,
//! swizzles, the built-ins, if/else, for-loops, user functions, and user
//! `struct` types + fixed-size arrays with dynamic indexing (so scripts can
//! define e.g. agents with custom properties and simulate them in update()).

use std::collections::HashMap;
use std::fmt::Write as _;

// Bytecode optimizer (FUG-125): decode → peephole/local/CFG passes → re-encode,
// run over the emitted code just before it is serialized in `finish`.
pub mod groups;
pub mod lang;
pub mod link;
mod lint;
mod memo;
mod opt;

pub use memo::{MemoConfig, MemoItem, MemoReport, Variance};

// -- types --------------------------------------------------------------------

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Ty {
    Float,
    Vec2,
    Vec3,
    Vec4,
    Int,   // native i32 (fast — no soft-float)
    Fixed, // Q16.16 fixed-point (fast fractional)
    // Reduced-precision fixed-point (FUG-10): `fixed8` is Q1.6 (s1.1.6) and
    // `fixed16` is Q1.14 (s1.1.14), both range [-2, 2). They enable the
    // accelerated integer sin/cos/exp path. Like `fixed`, the value rides in a
    // slot as a scaled integer, so +/-/neg/compare reuse the integer ops.
    Fixed8,
    Fixed16,
    Bool,
    Void,
    // Square float matrices, column-major (GLSL conventions): `mat3` is 9 slots
    // (3 columns of vec3), `mat4` is 16 (4 columns of vec4); `m[c]` is column c.
    // No VM opcode knows them: every matrix operation is lowered to the existing
    // vecN ops (`emit_mat_*`), so bytecode using them runs on any shipped VM.
    Mat3,
    Mat4,
    // Composite types (aggregate scalar/vec slots). The payload indexes the
    // compiler's `structs` / `arrays` side tables; their slot width comes from
    // `Compiler::ty_width` (NOT `Ty::width`, which only knows the primitives).
    Struct(u16),
    Array(u16),
    // A float-free colour result (FUG-122): 3 channel slots holding scaled
    // integers, produced by the fixed colour builtins (`hsv2rgb`/`palette`/`rgb`
    // on fixed args, or `rgb8`) and consumed ONLY by a `shade()` return, which
    // emits RetRgbFix / RetRgb8 (no clamp01()*255 soft-float). The payload is the
    // Q1.frac fraction width; the sentinel [`COLOR_I8`] means int 0..255 channels.
    Color(u8),
}

/// `Ty::Color` payload sentinel: channels are int 0..255 (→ RetRgb8) rather than
/// Q1.frac in [0,1] (→ RetRgbFix).
const COLOR_I8: u8 = 0xFF;
impl Ty {
    /// Primitive slot width. Composites return 0 here — use
    /// [`Compiler::ty_width`], which consults the struct/array tables.
    fn width(self) -> u8 {
        match self {
            Ty::Float | Ty::Int | Ty::Fixed | Ty::Fixed8 | Ty::Fixed16 | Ty::Bool => 1,
            Ty::Vec2 => 2,
            Ty::Vec3 => 3,
            Ty::Vec4 => 4,
            Ty::Color(_) => 3, // r, g, b channel slots
            Ty::Mat3 => 9,
            Ty::Mat4 => 16,
            Ty::Void | Ty::Struct(_) | Ty::Array(_) => 0,
        }
    }
    fn vec_of(n: u8) -> Ty {
        match n {
            1 => Ty::Float,
            2 => Ty::Vec2,
            3 => Ty::Vec3,
            _ => Ty::Vec4,
        }
    }
    /// A scalar or vecN (matrices are numeric too, but only the operators and
    /// builtins that lower them explicitly accept them; see [`Ty::is_mat`]).
    fn is_num(self) -> bool {
        !matches!(self, Ty::Bool | Ty::Void | Ty::Struct(_) | Ty::Array(_) | Ty::Color(_) | Ty::Mat3 | Ty::Mat4)
    }
    fn is_mat(self) -> bool {
        matches!(self, Ty::Mat3 | Ty::Mat4)
    }
    /// A matrix's dimension (3 or 4); 0 for anything else.
    fn mat_n(self) -> u8 {
        match self {
            Ty::Mat3 => 3,
            Ty::Mat4 => 4,
            _ => 0,
        }
    }
    fn mat_of(n: u8) -> Ty {
        if n == 3 {
            Ty::Mat3
        } else {
            Ty::Mat4
        }
    }
    fn is_vec(self) -> bool {
        matches!(self, Ty::Vec2 | Ty::Vec3 | Ty::Vec4)
    }
    fn is_scalar(self) -> bool {
        matches!(self, Ty::Float | Ty::Int | Ty::Fixed | Ty::Fixed8 | Ty::Fixed16)
    }
    /// Fraction bits for a fixed-family scalar (Int = 0 frac). `None` for float
    /// and non-scalars — the boundary that needs a soft-float conversion.
    fn fixed_frac(self) -> Option<u32> {
        match self {
            Ty::Int => Some(0),
            Ty::Fixed8 => Some(6),
            Ty::Fixed16 => Some(14),
            Ty::Fixed => Some(16),
            _ => None,
        }
    }
}

/// A field of a user `struct`: its name, type, and slot offset from the struct's
/// base (fields are laid out contiguously in declaration order).
#[derive(Clone)]
struct StructField {
    name: String,
    ty: Ty,
    offset: u8,
}

/// A registered `struct` type: its fields and total slot width.
#[derive(Clone)]
struct StructInfo {
    #[allow(dead_code)]
    name: String,
    fields: Vec<StructField>,
    width: u8,
}

/// A registered fixed-size array type `elem[count]`. Total width = elem_w*count.
#[derive(Clone, Copy)]
struct ArrayInfo {
    elem: Ty,
    elem_w: u8,
    count: u8,
}

/// Per-component storage precision codes for packed buffers/textures — mirrors
/// `fx_vm::comp`. Narrow formats pack a per-LED value into 1–2 bytes instead of a
/// 4-byte f32 slot (FUG-10). The `*F` variants store a compressed fixed but
/// present as a dequantized float (for float/vec colours); the plain fixed/int
/// variants present the raw scaled integer (the narrow first-class types).
mod comp {
    pub const F32: u8 = 0;
    pub const FIX16: u8 = 1;
    pub const FIX8: u8 = 2;
    pub const I16: u8 = 3;
    pub const I8: u8 = 4;
    pub const FIX16F: u8 = 5;
    pub const FIX8F: u8 = 6;
    pub const I32: u8 = 7;
}

/// A declared hidden buffer / texture. `kind` 0 = LED-arity (one element per
/// LED; the arena sizes it to led_count at run time), 1 = a WxH 2D texture.
/// `elem` is the component count of one element (1 = scalar … 4 = vec4) and
/// `comp` its per-component storage precision. Serialized into the `.fxb` buffer
/// table for the VM's LoadBuf/StoreBuf (see fx_vm).
#[derive(Clone, Copy)]
struct BufferInfo {
    kind: u8,
    elem: u8,
    comp: u8,
    w: u16,
    h: u16,
}

// -- uniform manifest ---------------------------------------------------------

#[derive(Clone, Debug, PartialEq)]
pub enum UiKind {
    Slider { min: f32, max: f32, step: f32 },
    Color,
    Toggle,
    Dropdown(Vec<String>),
    /// A `mat3`/`mat4` uniform: a numeric grid every component of which lies in
    /// `min..max` (the declared range, else [`MAT_DEFAULT_RANGE`]). Usually set
    /// by an API / OSC / tracker stream rather than by hand.
    Matrix { min: f32, max: f32 },
    /// A `uniform trigger` (docs/design/lamp-power.md): a float COUNTER a
    /// producer bumps (a driver's `fire()`, a client "fire" button); update()
    /// asks `fired(t)` whether it moved since the last frame.
    Trigger,
    /// `: vector [range] [step N]` on a vec2/vec3 (D-541 PR 4): a free vector
    /// edited on an XY pad (a vec3 adds a z slider). The range is the envelope
    /// (a per-component range rides in [`UniformInfo::comp_range`]); without
    /// one it is -1..1. Needs [`FXB_FORMAT_V2`].
    Vector { min: f32, max: f32, step: f32 },
    /// `: direction` on a vec2/vec3: a unit vector, edited on an angle dial
    /// (vec2) or a sphere (vec3). The default is normalised at compile time
    /// and the keypoint blend renormalises. Needs [`FXB_FORMAT_V2`].
    Direction,
    /// `: transform2d [range]` on a mat3 (D-541 PR 10, D-556): the matrix is a
    /// 2D homogeneous affine transform (column-major; translation in column
    /// 2), edited on a flat Move / Rotate / Scale gizmo. A plain `mat3`
    /// (`Matrix`) is a 3D rotation / linear transform instead. Same range
    /// rules as `Matrix`. Needs [`FXB_FORMAT_V2`].
    Transform2d { min: f32, max: f32 },
}

impl UiKind {
    /// The `.fxb` format an effect using this control needs (D-557): the
    /// widget kinds added after format 1 require firmware that knows them.
    /// Later widget PRs (persisted textures) add their kinds here, behind the
    /// SAME format 2.
    pub fn min_format(&self) -> u8 {
        match self {
            UiKind::Vector { .. } | UiKind::Direction | UiKind::Transform2d { .. } => FXB_FORMAT_V2,
            _ => FXB_FORMAT_V1,
        }
    }
}

/// The range of a `mat3`/`mat4` uniform declared without one (`uniform mat4
/// pose;`): wide enough for a pose in metres, finite so clients can clamp.
pub const MAT_DEFAULT_RANGE: f32 = 1000.0;

#[derive(Clone, Debug)]
pub struct UniformInfo {
    pub name: String,
    pub ty: Ty,
    pub slot: u16,
    pub ui: UiKind,
    pub default: Vec<f32>,
    /// What the control means, from the uniform's `//` comment (the line(s) right
    /// above the declaration, or trailing it). Empty when uncommented.
    pub doc: String,
    /// Physical unit, from an optional string after the UI annotation
    /// (`uniform float speed : 0..5 "m/s" = 1.0;`). Empty when unstated.
    pub unit: String,
    /// Per-component range of a vector uniform declared with the per-component
    /// form (`: vec3(-1,-1,0) .. vec3(1,1,2)`), as (mins, maxs); `None` for a
    /// scalar range (which applies to every component). The `ui` slider then
    /// carries the envelope (min of mins .. max of maxs).
    pub comp_range: Option<(Vec<f32>, Vec<f32>)>,
    /// The mesh/pool topic this uniform follows (`: topic "imu/quat"`, optionally `age`:
    /// the topic's age in seconds instead of its value). docs/design/mesh-messaging.md §2.3.
    pub topic: Option<(String, bool)>,
}

/// Longest topic name (firmware/mesh `topic::NAME_MAX`: fits the pool's 24-byte names).
pub const TOPIC_NAME_MAX: usize = 23;

/// The newest `.fxb` format version the compiler emits (the header's version
/// byte). Must equal `fx_vm::FORMAT_VERSION` (a test pins it): the device
/// rejects anything newer than the one it reports (welcome.fxb_format).
///
/// D-557: the format is bumped ONCE for the new uniform widget kinds and each
/// effect is stamped with the OLDEST format that describes it
/// ([`fxb_format_for`]), so an effect without new widgets still loads on old
/// firmware and only one that uses them asks for a firmware update.
pub const FXB_FORMAT_VERSION: u8 = FXB_FORMAT_LINK;
/// The original format: the bytecode and manifest every firmware runs.
pub const FXB_FORMAT_V1: u8 = 1;
/// Format 1 plus the D-541 widget kinds in the manifest (`vector`,
/// `direction`, `transform2d`; later persisted textures). The bytecode is
/// unchanged; the bump only tells old firmware to refuse an effect whose
/// controls it would mishandle.
pub const FXB_FORMAT_V2: u8 = 2;
/// Format 2 plus the wide-slot opcodes and a header with u16 state / uniform
/// counts (fx_vm::FORMAT_WIDE): stamped only on an effect with more than 255
/// state or uniform slots, which only a player with [`Limits::WIDE`] runs.
pub const FXB_FORMAT_WIDE: u8 = 3;
/// Format 3's header plus the `PhaseStep` opcode (D-678, fx_vm::FORMAT_PHASE):
/// stamped only on an effect that calls `phase_step()`, so firmware without the
/// opcode refuses it up front instead of faulting on it.
pub const FXB_FORMAT_PHASE: u8 = 4;
/// Format 4 plus the `PhaseSync` opcode (D-684, fx_vm::FORMAT_SYNC): stamped
/// only on an effect that calls `phase_sync()`.
pub const FXB_FORMAT_SYNC: u8 = 5;
/// Format 5 plus the extension block, its IMPORTS table and the `CallImport`
/// opcode (LED groups, fx_vm::FORMAT_LINK): stamped only on a core with at least
/// one import (`in_group()` & co.). Header: the wide header, then `ext_len`
/// (u16) and the extension block (TLVs) before the manifest.
pub const FXB_FORMAT_LINK: u8 = 6;
/// The IMPORTS extension's TLV tag (fx_vm::link::TAG_IMPORTS).
pub const EXT_TAG_IMPORTS: u8 = 0x01;
/// Most imports one core may declare (fx_vm::link::MAX_IMPORTS).
pub const MAX_IMPORTS: usize = 32;
/// Import classes (fx_vm::link::class).
pub const IMPORT_LED_CONST: u8 = 0;
pub const IMPORT_FIXTURE_CONST: u8 = 1;
/// Import return kinds (fx_vm::link::ret).
pub const IMPORT_RET_BOOL: u8 = 0;
pub const IMPORT_RET_INT: u8 = 1;
pub const IMPORT_RET_UNIT: u8 = 2;

/// One import of a core (`Compiled::imports`): slot `slot` is `func(path)`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ImportInfo {
    pub slot: u8,
    /// "in_group", "group_index", "group_count", "group_t" or "group_child_t".
    pub func: String,
    pub path: String,
    pub class: u8,
    pub ret: u8,
}

impl ImportInfo {
    /// The IMPORTS symbol: `"<func>:<path>"`.
    pub fn sym(&self) -> String {
        format!("{}:{}", self.func, self.path)
    }
    /// The raw default (BOOL 0, INT -1 for group_index else 0, UNIT q 0).
    pub fn default_raw(&self) -> i32 {
        group_default(&self.func)
    }
}

/// The group built-ins: (name, class, ret, default).
pub const GROUP_FUNCS: &[(&str, u8, u8, i32)] = &[
    ("in_group", IMPORT_LED_CONST, IMPORT_RET_BOOL, 0),
    ("group_index", IMPORT_LED_CONST, IMPORT_RET_INT, -1),
    ("group_count", IMPORT_FIXTURE_CONST, IMPORT_RET_INT, 0),
    ("group_t", IMPORT_LED_CONST, IMPORT_RET_UNIT, 0),
    ("group_child_t", IMPORT_LED_CONST, IMPORT_RET_UNIT, 0),
];

/// The default raw value of group function `func` (0 for an unknown one).
pub fn group_default(func: &str) -> i32 {
    GROUP_FUNCS.iter().find(|g| g.0 == func).map_or(0, |g| g.3)
}

/// The IMPORTS TLV value for `imports` (n, then per entry class, ret, default
/// i32 LE, sym_len, sym).
pub fn imports_value(imports: &[ImportInfo]) -> Vec<u8> {
    let mut v = vec![imports.len() as u8];
    for i in imports {
        let sym = i.sym();
        v.push(i.class);
        v.push(i.ret);
        v.extend_from_slice(&i.default_raw().to_le_bytes());
        v.push(sym.len() as u8);
        v.extend_from_slice(sym.as_bytes());
    }
    v
}

/// The `.fxb` format an effect with these uniforms is stamped with: the
/// newest format any of its controls needs (format 1 when none is new).
pub fn fxb_format_for(uniforms: &[UniformInfo]) -> u8 {
    uniforms.iter().map(|u| u.ui.min_format()).max().unwrap_or(FXB_FORMAT_V1)
}

/// Longest doc string embedded per uniform (bytes). The manifest rides inside the
/// `.fxb`, which the device caps at 4 KiB, so a long comment is truncated there.
pub const MAX_UNIFORM_DOC: usize = 120;

#[derive(Clone, Debug)]
pub struct Diagnostic {
    pub line: u32,
    pub col: u32,
    pub msg: String,
}

/// A driver `export` (FUG-107, docs/design/sensor-core.md §8): a named value a
/// driver's `poll()` writes into a state slot. The firmware publishes it into
/// the uniform pool under `name`, so any effect uniform of that name follows
/// it. `unit` is a free-form display hint ("°C", "counts"); empty if none.
#[derive(Clone, Debug)]
pub struct ExportInfo {
    pub name: String,
    pub ty: Ty,
    pub slot: u16,
    pub unit: String,
    /// Published under this topic instead of `name` (`export ... : topic "rock/spin"`).
    pub topic: Option<String>,
}

impl ExportInfo {
    /// Slots (components) this export occupies.
    pub fn width(&self) -> u8 {
        self.ty.width()
    }
}

pub struct Compiled {
    pub fxb: Vec<u8>,
    pub uniforms: Vec<UniformInfo>,
    /// Driver exports (empty for an effect).
    pub exports: Vec<ExportInfo>,
    /// What the variance pass hoisted into update() / bracketed with the per-LED
    /// cache (empty when the optimizer or the pass is off). See `memo.rs`.
    pub memo: MemoReport,
    /// Non-fatal warnings, each `msg` prefixed "warning: ". Two kinds, told
    /// apart by the message prefix (see [`PERF_WARNING_PREFIX`]):
    /// - correctness lints (`lint.rs`), e.g. a rate uniform multiplying `time`
    ///   inside a phase, or a `state` update() grows without bound (it stalls
    ///   after days of uptime) — fix these;
    /// - perf warnings ("warning: perf: ..."): places where the source asks for
    ///   soft-float the author almost certainly didn't mean (a float literal
    ///   promoting fixed maths, `pow(x, 2.0)`, ...). Per-LED code only (shade()
    ///   and helpers), so each one costs cycles on every LED every frame. The
    ///   program runs, but slower than it should.
    pub warnings: Vec<Diagnostic>,
    /// Where each named `state` variable and local / parameter lives in the VM's
    /// state / locals slots — the FX debugger's symbol table (docs/design/
    /// fx-debugger.md), to name the slots a device snapshot reports.
    pub symbols: Vec<DebugSym>,
    /// The core's imports (LED group queries), by slot; empty for most effects.
    /// Non-empty means a format-6 core that a per-fixture group module links.
    pub imports: Vec<ImportInfo>,
}

/// One named VM slot range (see [`Compiled::symbols`]).
#[derive(Clone, Debug, PartialEq)]
pub struct DebugSym {
    pub name: String,
    /// "state", "local", "param" or "buffer" (slot = the buffer index).
    pub kind: &'static str,
    /// The function a local / param belongs to ("" for state).
    pub func: String,
    pub slot: u16,
    pub width: u8,
}

/// The symbol table as JSON: [{name, kind, func, slot, width}].
pub fn symbols_json(syms: &[DebugSym]) -> String {
    let items: Vec<String> = syms
        .iter()
        .map(|d| {
            format!(
                "{{\"name\":\"{}\",\"kind\":\"{}\",\"func\":\"{}\",\"slot\":{},\"width\":{}}}",
                d.name, d.kind, d.func, d.slot, d.width
            )
        })
        .collect();
    format!("[{}]", items.join(","))
}


/// Compiler knobs (see [`compile_with`]).
#[derive(Clone, Debug)]
pub struct CompileOptions {
    /// Run the bytecode optimizer (FUG-125). Off for differential tests.
    pub optimize: bool,
    /// The variance pass (per-frame hoisting + per-LED memoization); only runs
    /// with `optimize`. `None` disables it (the `--no-memo` A/B leg).
    pub memo: Option<MemoConfig>,
    /// The target player's state / uniform slot arrays. Defaults to the C6's.
    pub limits: Limits,
}

impl Default for CompileOptions {
    fn default() -> Self {
        CompileOptions { optimize: true, memo: Some(MemoConfig::default()), limits: Limits::default() }
    }
}

/// The slot arrays of the VM an effect is compiled for (fx_vm::MAX_STATE /
/// MAX_UNIFORM_SLOTS of that build). A program that needs more is a compile
/// error naming the limit; one with more than 255 of either is stamped `.fxb`
/// format 3 ([`FXB_FORMAT_WIDE`]) and uses the wide-slot opcodes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Limits {
    pub state_slots: usize,
    pub uniform_slots: usize,
}

impl Limits {
    /// The ESP32-C6 player (and every player before format 3).
    pub const C6: Limits = Limits { state_slots: 128, uniform_slots: 128 };
    /// The P4, the host player and the web preview (fx_vm built with `fx_wide`).
    pub const WIDE: Limits = Limits { state_slots: 512, uniform_slots: 512 };
}

impl Default for Limits {
    fn default() -> Self {
        Limits::C6
    }
}

// -- lexer --------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq)]
enum Tok {
    Ident(String),
    Num(f32, bool), // value, is_int
    /// A numeric literal with a fixed-point suffix: `0.6fx` (fixed, Q16.16),
    /// `0.6fx16` (fixed16, Q1.14), `0.6fx8` (fixed8, Q1.6) — sugar for
    /// `fixed(0.6)` / `fixed16(0.6)` / `fixed8(0.6)`, folded to the same constant.
    FixNum(f32, bool, Ty), // value, is_int, target type
    Str(String),
    Sym(char),
    Sym2([char; 2]), // == <= >= != && ||
    Range,           // ..
    Eof,
}

struct Lexer<'a> {
    s: &'a [u8],
    i: usize,
    line: u32,
    col: u32,
    /// Every `//` comment: (line, own_line, text) — `own_line` when nothing but
    /// whitespace precedes it on its line. A uniform's doc string comes from these.
    comments: Vec<(u32, bool, String)>,
    /// Whether a token has been read on the current line (for `own_line`).
    token_on_line: bool,
}
impl<'a> Lexer<'a> {
    fn new(s: &'a str) -> Self {
        Lexer { s: s.as_bytes(), i: 0, line: 1, col: 1, comments: Vec::new(), token_on_line: false }
    }
    fn bump(&mut self) -> u8 {
        let c = self.s[self.i];
        self.i += 1;
        if c == b'\n' {
            self.line += 1;
            self.col = 1;
            self.token_on_line = false;
        } else {
            self.col += 1;
        }
        c
    }
    fn peek(&self, k: usize) -> u8 {
        *self.s.get(self.i + k).unwrap_or(&0)
    }
    fn next(&mut self) -> Result<(Tok, u32, u32), Diagnostic> {
        loop {
            while self.i < self.s.len() && (self.s[self.i] as char).is_whitespace() {
                self.bump();
            }
            // line comments (kept: a uniform's doc string is its comment)
            if self.peek(0) == b'/' && self.peek(1) == b'/' {
                let (line, own_line) = (self.line, !self.token_on_line);
                let start = self.i;
                while self.i < self.s.len() && self.s[self.i] != b'\n' {
                    self.bump();
                }
                let text = String::from_utf8_lossy(&self.s[start..self.i]);
                let text = text.trim_start_matches('/').trim().to_string();
                self.comments.push((line, own_line, text));
                continue;
            }
            break;
        }
        self.token_on_line = true;
        let (line, col) = (self.line, self.col);
        if self.i >= self.s.len() {
            return Ok((Tok::Eof, line, col));
        }
        let c = self.peek(0);
        if (c as char).is_ascii_alphabetic() || c == b'_' {
            let mut id = String::new();
            while self.i < self.s.len()
                && ((self.s[self.i] as char).is_ascii_alphanumeric() || self.s[self.i] == b'_')
            {
                id.push(self.bump() as char);
            }
            return Ok((Tok::Ident(id), line, col));
        }
        if (c as char).is_ascii_digit() || (c == b'.' && (self.peek(1) as char).is_ascii_digit()) {
            let mut num = String::new();
            let mut is_int = true;
            while self.i < self.s.len() {
                let d = self.s[self.i];
                if (d as char).is_ascii_digit() {
                    num.push(self.bump() as char);
                } else if d == b'.' && self.peek(1) != b'.' {
                    is_int = false;
                    num.push(self.bump() as char);
                } else {
                    break;
                }
            }
            let v: f32 = num.parse().map_err(|_| Diagnostic {
                line,
                col,
                msg: format!("bad number '{num}'"),
            })?;
            // Fixed-point suffix: `fx`, `fx16` or `fx8`, ending the literal.
            if self.peek(0) == b'f' && self.peek(1) == b'x' {
                let mut j = self.i + 2;
                while j < self.s.len() && ((self.s[j] as char).is_ascii_alphanumeric() || self.s[j] == b'_') {
                    j += 1;
                }
                let suffix = std::str::from_utf8(&self.s[self.i..j]).unwrap_or("");
                let ty = match suffix {
                    "fx" => Ty::Fixed,
                    "fx16" => Ty::Fixed16,
                    "fx8" => Ty::Fixed8,
                    _ => {
                        return Err(Diagnostic {
                            line,
                            col,
                            msg: format!(
                                "unknown fixed-point suffix '{suffix}' on '{num}': use fx (fixed), fx16 (fixed16) or fx8 (fixed8)"
                            ),
                        })
                    }
                };
                // The narrow types hold [-2, 2): a literal at or past 2 would wrap.
                if matches!(ty, Ty::Fixed8 | Ty::Fixed16) && v >= 2.0 {
                    let name = if ty == Ty::Fixed8 { "fixed8" } else { "fixed16" };
                    return Err(Diagnostic {
                        line,
                        col,
                        msg: format!("'{num}{suffix}' is out of range: {name} holds [-2, 2)"),
                    });
                }
                while self.i < j {
                    self.bump();
                }
                return Ok((Tok::FixNum(v, is_int, ty), line, col));
            }
            return Ok((Tok::Num(v, is_int), line, col));
        }
        if c == b'"' {
            self.bump();
            let mut sv = String::new();
            while self.i < self.s.len() && self.s[self.i] != b'"' {
                sv.push(self.bump() as char);
            }
            if self.i < self.s.len() {
                self.bump();
            }
            return Ok((Tok::Str(sv), line, col));
        }
        // two-char operators
        let c2 = self.peek(1);
        if c == b'.' && c2 == b'.' {
            self.bump();
            self.bump();
            return Ok((Tok::Range, line, col));
        }
        for (a, b) in [
            (b'=', b'='),
            (b'<', b'='),
            (b'>', b'='),
            (b'!', b'='),
            (b'&', b'&'),
            (b'|', b'|'),
        ] {
            if c == a && c2 == b {
                self.bump();
                self.bump();
                return Ok((Tok::Sym2([a as char, b as char]), line, col));
            }
        }
        self.bump();
        Ok((Tok::Sym(c as char), line, col))
    }
}

// -- parser / codegen ---------------------------------------------------------

#[derive(Clone, Copy)]
enum SymKind {
    Uniform,
    State,
    Local,
    /// A hidden buffer/texture. `Sym::slot` is the buffer id (index into
    /// `Compiler::buffers`), not a VM slot; access is via LoadBuf/StoreBuf.
    Buffer,
}
#[derive(Clone, Copy)]
struct Sym {
    kind: SymKind,
    slot: u16,
    ty: Ty,
}

#[derive(Clone)]
struct FuncInfo {
    entry: u16,
    params: Vec<Ty>,
    ret: Ty,
}

/// A resolved access path (`base` variable + `[index]` / `.field` steps) reduced
/// to one addressable slot form. `off` folds every static struct offset and
/// constant array index; `dynamic` marks that a runtime index expression was
/// already emitted (so the `*_IDX` ops apply, addressing base + i*stride + off).
#[derive(Clone, Copy)]
struct Place {
    kind: SymKind,
    base: u16,
    off: u8,
    dynamic: bool,
    stride: u8,
    count: u8,
    ty: Ty,
    width: u8,
}

pub struct Compiler {
    lx_toks: Vec<(Tok, u32, u32)>,
    /// The source's `//` comments (line, own_line, text), for uniform doc strings.
    comments: Vec<(u32, bool, String)>,
    p: usize,
    // symbol tables
    syms: HashMap<String, Sym>,
    funcs: HashMap<String, FuncInfo>,
    // composite type tables (indexed by Ty::Struct / Ty::Array payloads)
    structs: Vec<StructInfo>,
    arrays: Vec<ArrayInfo>,
    buffers: Vec<BufferInfo>,
    struct_names: HashMap<String, u16>,
    cur_fn_is_entry: bool,
    /// The function being compiled: the FX debugger's symbol table names each
    /// local / param's function with it, and perf warnings are only for per-LED
    /// code (not update() / poll()).
    cur_fn: String,
    /// Non-fatal perf diagnostics ("warning: perf: ..."; see `Compiled::warnings`).
    perf_warnings: Vec<Diagnostic>,
    /// For the call being compiled: the float literal each argument was (if it
    /// was one), set by `call_args` — feeds the mixed fixed/float warning.
    call_lits: Vec<Option<f32>>,
    uniforms: Vec<UniformInfo>,
    n_uniform_slots: u16,
    n_state: u16,
    n_locals: u8,
    // `shared state` declarations (slot, width): the .fxb's shared-state footer
    // (FLAG_SHARED_STATE).
    shared_state: Vec<(u16, u8)>,
    // FX debugger symbol table (cur_fn above names each entry's function).
    dbg_syms: Vec<DebugSym>,
    // const pool (raw 32-bit words: f32 bits, or i32/Q16.16 bit patterns)
    consts: Vec<u32>,
    // output code (per function)
    code: Vec<u8>,
    update_entry: u16,
    shade_entry: u16,
    // FUG-122: provenance of the most recent scalar context load, so a cast of it
    // to a fixed/int type can be lowered to a single LoadCtxFix (reading the
    // per-LED fixed cache) instead of LoadCtx + a soft-float FixFromF. Valid only
    // while `end == code.len()` (any later emit invalidates it). See `coerce`.
    ctx_prov: Option<CtxProv>,
    // FUG-122: the numeric literal most recently emitted (a PushConst), so a cast
    // of it to fixed/int folds at COMPILE time into a fixed/int const rather than
    // a per-iteration soft-float FixFromF/F2Fix. Valid while `pos+3 == code.len()`.
    last_const: Option<ConstProv>,
    // FUG-122: set once the program emits a LoadCtxFix, so `.fxb` carries
    // FLAG_USES_CTXFIX and the host can skip building the per-LED fixed context
    // mirrors for all-float programs.
    emitted_ctxfix: bool,
    // FUG-122: set once the program references `led.uv` (float or fixed), so the
    // host can skip the per-LED soft-float uv projection when it's unset.
    uses_uv: bool,
    uses_room: bool,
    // FUG-107: driver exports, and the poll() entry (stored in the shade slot
    // of the header with FLAG_DRIVER — no format-version bump).
    exports: Vec<ExportInfo>,
    /// `export int`: (the int's state slot, the float copy's slot that is published).
    int_exports: Vec<(u16, u16)>,
    /// `uniform trigger` name -> the hidden state slot holding the count
    /// `fired()` last saw.
    trigger_last: HashMap<String, u16>,
    // D-678: the hidden state slot each `phase_step()`ed state variable carries
    // (the low bits of its exact Q0.32 phase), by variable name.
    phase_hidden: HashMap<String, u16>,
    // Set once the program emits a PhaseStep: the `.fxb` is stamped format 4.
    uses_phase_step: bool,
    // D-684: the second hidden slot (the clock's last tick count) of each
    // `phase_sync()`ed state variable, and whether the program emits a
    // PhaseSync (format 5).
    phase_last: HashMap<String, u16>,
    uses_phase_sync: bool,
    /// LED group queries (`in_group("tips")` & co.), interned by symbol in
    /// order of first use: the core's IMPORTS table (format 6).
    imports: Vec<ImportInfo>,
    poll_entry: u16,
    /// `state T x = expr;` initialisers (D-500), in declaration order: the
    /// slot, type, token index of `expr` and the state's name. Compiled into
    /// the init block (see [`Compiler::emit_init_block`]).
    state_inits: Vec<(u16, Ty, usize, String)>,
    /// `void init() { ... }` (D-500): the token index of its `{`. Its body is
    /// compiled into the init block after the program's other declarations.
    init_body: Option<usize>,
    /// While compiling init()'s body: the `return;` jumps to patch to its end.
    init_returns: Option<Vec<usize>>,
    /// While compiling a state initial value (D-506): it must be a compile-time
    /// constant, so anything that reads the program's inputs is an error.
    const_init: bool,
    /// The init block was emitted: the `.fxb` gets [`FLAG_INIT`].
    has_init: bool,
    // FUG-125: run the bytecode optimizer in `finish`. Off only for the
    // differential test harness / instruction-count measurements.
    optimize: bool,
    // The variance pass config (None = off); runs inside the optimizer.
    memo: Option<MemoConfig>,
    // Source lints (lint.rs): expression taints + the warnings they raised.
    lint: lint::Lint,
    /// The current function's matrix-lowering scratch locals (slot, width):
    /// operands of a lowered matrix op are parked here and read back column by
    /// column. Live only inside one lowering sequence (which contains no calls
    /// and no nested lowering), so one region per function is reused by all.
    mat_scratch: Option<(u8, u8)>,
    /// The target VM's slot arrays ([`CompileOptions::limits`]).
    limits: Limits,
    /// The host watch build's instrumentation (None in every normal build).
    watch: Option<Box<WatchCtx>>,
}

/// A just-emitted numeric literal, for the constant-cast fold (FUG-122).
#[derive(Clone, Copy)]
struct ConstProv {
    pos: usize,
    bits: u32,
    is_int: bool,
}

/// Where in the code stream a context value was just loaded, for the LoadCtxFix
/// peephole (FUG-122). `comp` is the swizzled scalar component, or [`CTX_WHOLE`]
/// for an un-swizzled vector (not yet reducible to a fixed scalar).
#[derive(Clone, Copy)]
struct CtxProv {
    id: u8,
    comp: u8,
    start: usize,
    end: usize,
}
const CTX_WHOLE: u8 = 0xFF;

/// The message prefix of a perf warning in [`Compiled::warnings`] ("it runs, but
/// slower than it should"); every other warning is a correctness lint ("fix
/// these"). Hosts tell the two kinds apart by it.
pub const PERF_WARNING_PREFIX: &str = "warning: perf: ";

/// A literal as the author would write it (`0.6`, `2.0`, `-0.25`).
fn fmt_lit(v: f32) -> String {
    let t = format!("{v}");
    if t.contains('.') || t.contains('e') || t.contains("inf") || t.contains("NaN") {
        t
    } else {
        format!("{t}.0")
    }
}

/// Compile GLSL-ish source to `.fxb` + manifest, or a list of diagnostics.
/// Runs the bytecode optimizer (FUG-125); see [`compile_opts`] to disable it.
pub fn compile(src: &str) -> Result<Compiled, Vec<Diagnostic>> {
    compile_opts(src, true)
}

/// Like [`compile`], but with the bytecode optimizer explicitly toggled. The
/// unoptimized path exists for the differential test harness (compile both ways,
/// prove the fx_vm renders identical RGB) and for measuring the optimizer's
/// instruction-count win against the golden device profile.
pub fn compile_opts(src: &str, optimize: bool) -> Result<Compiled, Vec<Diagnostic>> {
    compile_with(src, &CompileOptions { optimize, ..Default::default() })
}

/// Variance classification of `shade()`'s maximal non-dynamic value ranges
/// (mnemonic listing, class) — what the memo pass reasons about, for tests and
/// tooling. Empty on a compile error.
pub fn classify_shade(src: &str) -> Vec<(String, Variance)> {
    let Some(mut c) = parse_program(src, true) else { return Vec::new() };
    let bufs = c.buf_shapes();
    opt::classify(&c.code, &mut c.consts, c.update_entry, c.shade_entry, &bufs)
}

fn parse_program(src: &str, optimize: bool) -> Option<Compiler> {
    let mut lx = Lexer::new(src);
    let mut toks = Vec::new();
    loop {
        match lx.next() {
            Ok(t) => {
                let eof = t.0 == Tok::Eof;
                toks.push(t);
                if eof {
                    break;
                }
            }
            Err(_) => return None,
        }
    }
    let mut c = Compiler::new(toks, std::mem::take(&mut lx.comments), optimize, None);
    c.program().ok()?;
    Some(c)
}

/// Compile with explicit [`CompileOptions`].
pub fn compile_with(src: &str, opts: &CompileOptions) -> Result<Compiled, Vec<Diagnostic>> {
    let optimize = opts.optimize;
    let mut lx = Lexer::new(src);
    let mut toks = Vec::new();
    loop {
        match lx.next() {
            Ok(t) => {
                let eof = t.0 == Tok::Eof;
                toks.push(t);
                if eof {
                    break;
                }
            }
            Err(d) => return Err(vec![d]),
        }
    }
    let memo = opts.memo.clone().map(|m| MemoConfig { state_cap: opts.limits.state_slots, ..m });
    let mut c = Compiler::new(toks, std::mem::take(&mut lx.comments), optimize, memo);
    c.limits = opts.limits;
    match c.program() {
        Ok(()) => Ok(c.finish()),
        Err(d) => Err(vec![d]),
    }
}

// -- host watch build (D-541 Watch) --------------------------------------------
//
// The editor's Watch pane shows the value of any expression the author selects,
// frame by frame, on the HOST preview only (owner answer D-550). The watch build
// is `__watch(k, expr)` without touching the source text: the selected byte
// range must be exactly the token span of one sub-expression the parser builds
// (a recursive-descent parse records every expression span it completes), and
// right after that sub-expression's code the compiler emits a copy of its value
// into hidden storage while leaving the value on the stack, so the program
// computes exactly what it did. Wrapping the text instead would silently change
// `a + b` selected inside `a + b * c` into `(a + b) * c`; the span check reports
// "selection is not an expression" there.
//
// Storage: in update() / init() / poll() a fresh `state` slot range (one value
// per frame); in shade() and helpers a hidden LED-arity buffer of raw 32-bit
// words per up-to-4 components, written at `led.idx` (one value per LED; the
// last write wins inside a loop). The build runs with the optimizer and the
// variance pass OFF so every watched value is computed as written. It is never
// sent to a device (the extra buffers and slots are host-only).

/// Where a watched value lands in the watch VM (see [`WatchInfo`]).
#[derive(Clone, Debug, PartialEq)]
pub enum WatchStore {
    /// Not stored (an error, or an expression that never runs per frame).
    None,
    /// `width` state words from `slot` (update() / init() / poll()).
    State { slot: u8 },
    /// Per-LED: buffer ids, each holding up to 4 raw words per LED.
    Led { buffers: Vec<u8> },
}

/// One watched expression of a [`compile_watch`] build.
#[derive(Clone, Debug, PartialEq)]
pub struct WatchInfo {
    /// Why it can't be watched (the selection is not an expression, ...).
    pub error: Option<String>,
    /// Source type name (`float`, `vec3`, `int`, `fixed`, `bool`, `mat4`, `color`).
    pub ty: String,
    /// Words (components).
    pub width: u8,
    /// How to read one raw word: `f32`, `i32`, `bool`, or `qN` (a signed
    /// fixed-point integer with N fraction bits), `u8` (int 0..255 colour).
    pub decode: String,
    /// Variance class: Const / Led / Frame / Dynamic (what it depends on).
    pub class: Option<Variance>,
    /// The function the expression is in ("" when none).
    pub func: String,
    pub store: WatchStore,
    /// Where the expression starts (1-based, byte column like diagnostics).
    pub line: u32,
    pub col: u32,
}

/// A [`compile_watch`] result: the instrumented program and one entry per range.
pub struct WatchCompiled {
    pub result: Result<Compiled, Vec<Diagnostic>>,
    pub watches: Vec<WatchInfo>,
}

/// Per-compile watch instrumentation state.
struct WatchCtx {
    /// Token span (first token, one past the last) -> watch index.
    spans: HashMap<(usize, usize), usize>,
    infos: Vec<WatchInfo>,
    /// Whether each watch reached a checkpoint at all.
    seen: Vec<bool>,
    /// (span start, span end, code length) after the last emission: the same
    /// value returning through the outer precedence levels is one watch.
    last: Option<(usize, usize, usize)>,
    /// This function's scratch locals (function name, slot, width).
    scratch: Option<(String, u8, u8)>,
    /// Code offsets of the slot byte of each watch STORE_STATE / the id byte of
    /// each watch STORE_BUF (with its chunk), patched once the program is
    /// parsed: the hidden storage goes AFTER every slot and buffer the program
    /// itself declares, so those keep the indices they have in the normal build
    /// (the watch VM can then be synced from the live preview's state + arena).
    state_patches: Vec<(usize, usize)>,
    buf_patches: Vec<(usize, usize, usize)>,
}

/// The message for a selection that is not one whole expression.
pub const WATCH_NOT_AN_EXPRESSION: &str = "selection is not an expression";
/// The message for an expression in a declaration (never evaluated per frame).
pub const WATCH_NOT_PER_FRAME: &str = "a declaration: not evaluated each frame";

/// Compile `src` as a host watch build watching each byte range in `ranges`
/// (start inclusive, end exclusive; surrounding whitespace is ignored). The
/// program compiles exactly when `src` does; a range that is not one whole
/// sub-expression gets [`WATCH_NOT_AN_EXPRESSION`] and is simply not watched.
pub fn compile_watch(src: &str, ranges: &[(usize, usize)]) -> WatchCompiled {
    let blank = |error: Option<String>| WatchInfo {
        error,
        ty: String::new(),
        width: 0,
        decode: String::new(),
        class: None,
        func: String::new(),
        store: WatchStore::None,
        line: 0,
        col: 0,
    };
    // Lex, keeping each token's byte extent.
    let line_starts: Vec<usize> =
        std::iter::once(0).chain(src.bytes().enumerate().filter(|&(_, b)| b == b'\n').map(|(i, _)| i + 1)).collect();
    let mut lx = Lexer::new(src);
    let mut toks = Vec::new();
    let mut extents = Vec::new();
    loop {
        match lx.next() {
            Ok(t) => {
                let start = line_starts.get(t.1 as usize - 1).copied().unwrap_or(0) + t.2 as usize - 1;
                extents.push((start, lx.i));
                let eof = t.0 == Tok::Eof;
                toks.push(t);
                if eof {
                    break;
                }
            }
            Err(d) => {
                return WatchCompiled {
                    result: Err(vec![d]),
                    watches: ranges.iter().map(|_| blank(None)).collect(),
                }
            }
        }
    }
    let bytes = src.as_bytes();
    let mut spans = HashMap::new();
    let mut infos = Vec::new();
    for (k, &(a, b)) in ranges.iter().enumerate() {
        let (mut a, mut b) = (a.min(bytes.len()), b.min(bytes.len()));
        while a < b && bytes[a].is_ascii_whitespace() {
            a += 1;
        }
        while b > a && bytes[b - 1].is_ascii_whitespace() {
            b -= 1;
        }
        let first = extents.iter().position(|&(s, _)| s == a);
        let last = extents.iter().position(|&(_, e)| e == b);
        let mut info = blank(None);
        match (first, last) {
            (Some(f), Some(l)) if a < b && f <= l && toks[l].0 != Tok::Eof => {
                info.line = toks[f].1;
                info.col = toks[f].2;
                if spans.contains_key(&(f, l + 1)) {
                    info.error = Some("already watched".into());
                } else {
                    spans.insert((f, l + 1), k);
                }
            }
            _ => info.error = Some(WATCH_NOT_AN_EXPRESSION.into()),
        }
        infos.push(info);
    }
    let n = infos.len();
    let mut c = Compiler::new(toks, std::mem::take(&mut lx.comments), false, None);
    c.watch = Some(Box::new(WatchCtx {
        spans,
        infos,
        seen: vec![false; n],
        last: None,
        scratch: None,
        state_patches: Vec::new(),
        buf_patches: Vec::new(),
    }));
    let r = c.program();
    let mut w = c.watch.take().map(|w| *w);
    if r.is_ok() {
        if let Some(w) = w.as_mut() {
            if let Err(k) = c.watch_alloc(w) {
                // Out of hidden storage: build again without this watch.
                let mut rs = ranges.to_vec();
                rs[k] = (0, 0);
                let mut again = compile_watch(src, &rs);
                again.watches[k].error = Some("too many watches for this effect's free state slots".into());
                return again;
            }
        }
    }
    let result = match r {
        Ok(()) => Ok(c.finish()),
        Err(d) => Err(vec![d]),
    };
    let mut watches = Vec::new();
    if let Some(w) = w {
        for (mut info, seen) in w.infos.into_iter().zip(w.seen) {
            if info.error.is_none() && !seen {
                info.error = Some(WATCH_NOT_AN_EXPRESSION.into());
            }
            watches.push(info);
        }
    }
    WatchCompiled { result, watches }
}

/// The watches as JSON: [{error, ty, width, decode, class, func, store,
/// state_slot, buffers, line, col}] (`store` is "none", "state" or "led").
pub fn watches_json(ws: &[WatchInfo]) -> String {
    let items: Vec<String> = ws
        .iter()
        .map(|w| {
            let (store, slot, bufs) = match &w.store {
                WatchStore::None => ("none", -1i32, Vec::new()),
                WatchStore::State { slot } => ("state", *slot as i32, Vec::new()),
                WatchStore::Led { buffers } => ("led", -1, buffers.clone()),
            };
            let class = match w.class {
                Some(Variance::Const) => "\"const\"",
                Some(Variance::Led) => "\"led\"",
                Some(Variance::Frame) => "\"frame\"",
                Some(Variance::Dynamic) => "\"dynamic\"",
                None => "null",
            };
            let error = match &w.error {
                Some(e) => json_str(e, usize::MAX),
                None => "null".into(),
            };
            let bufs: Vec<String> = bufs.iter().map(|b| b.to_string()).collect();
            format!(
                "{{\"error\":{error},\"ty\":\"{}\",\"width\":{},\"decode\":\"{}\",\"class\":{class},\"func\":{},\
                 \"store\":\"{store}\",\"state_slot\":{slot},\"buffers\":[{}],\"line\":{},\"col\":{}}}",
                w.ty,
                w.width,
                w.decode,
                json_str(&w.func, usize::MAX),
                bufs.join(","),
                w.line,
                w.col
            )
        })
        .collect();
    format!("[{}]", items.join(","))
}

const NO_ENTRY: u16 = 0xFFFF;
// Mirror the VM's local-array size (fx_vm::MAX_LOCALS) so the compiler rejects
// programs that would overflow it at runtime. State and uniform slots depend on
// the target ([`Limits`]).
const MAX_LOCALS: usize = 128;

/// A column-major n×n identity (a matrix uniform's default).
fn mat_identity(n: u8) -> Vec<f32> {
    let n = n as usize;
    (0..n * n).map(|i| if i / n == i % n { 1.0 } else { 0.0 }).collect()
}

/// A primitive type's source name (diagnostics).
fn ty_name(t: Ty) -> &'static str {
    match t {
        Ty::Float => "float",
        Ty::Vec2 => "vec2",
        Ty::Vec3 => "vec3",
        Ty::Vec4 => "vec4",
        Ty::Int => "int",
        Ty::Fixed => "fixed",
        Ty::Fixed8 => "fixed8",
        Ty::Fixed16 => "fixed16",
        Ty::Bool => "bool",
        Ty::Mat3 => "mat3",
        Ty::Mat4 => "mat4",
        _ => "value",
    }
}

impl Compiler {
    fn new(
        toks: Vec<(Tok, u32, u32)>,
        comments: Vec<(u32, bool, String)>,
        optimize: bool,
        memo: Option<MemoConfig>,
    ) -> Compiler {
        Compiler {
            lx_toks: toks,
            comments,
            p: 0,
            syms: HashMap::new(),
            funcs: HashMap::new(),
            structs: Vec::new(),
            arrays: Vec::new(),
            buffers: Vec::new(),
            struct_names: HashMap::new(),
            cur_fn_is_entry: false,
            cur_fn: String::new(),
            perf_warnings: Vec::new(),
            call_lits: Vec::new(),
            uniforms: Vec::new(),
            n_uniform_slots: 0,
            n_state: 0,
            n_locals: 0,
            shared_state: Vec::new(),
            dbg_syms: Vec::new(),
            consts: Vec::new(),
            code: Vec::new(),
            update_entry: 0xFFFF,
            shade_entry: 0xFFFF,
            ctx_prov: None,
            last_const: None,
            emitted_ctxfix: false,
            uses_uv: false,
            uses_room: false,
            exports: Vec::new(),
            int_exports: Vec::new(),
            trigger_last: HashMap::new(),
            phase_hidden: HashMap::new(),
            uses_phase_step: false,
            phase_last: HashMap::new(),
            uses_phase_sync: false,
            imports: Vec::new(),
            poll_entry: NO_ENTRY,
            state_inits: Vec::new(),
            init_body: None,
            init_returns: None,
            const_init: false,
            has_init: false,
            optimize,
            memo,
            lint: lint::Lint::default(),
            mat_scratch: None,
            limits: Limits::default(),
            watch: None,
        }
    }

    /// Per-buffer element counts (the memo pass's stack model needs them).
    fn buf_shapes(&self) -> Vec<memo::BufShape> {
        self.buffers.iter().map(|b| memo::BufShape { elem: b.elem }).collect()
    }

    fn err<T>(&self, msg: impl Into<String>) -> Result<T, Diagnostic> {
        let (_, line, col) = &self.lx_toks[self.p.min(self.lx_toks.len() - 1)];
        Err(Diagnostic {
            line: *line,
            col: *col,
            msg: msg.into(),
        })
    }
    fn cur(&self) -> &Tok {
        &self.lx_toks[self.p].0
    }
    fn advance(&mut self) -> Tok {
        let t = self.lx_toks[self.p].0.clone();
        if self.p + 1 < self.lx_toks.len() {
            self.p += 1;
        }
        t
    }
    fn eat_sym(&mut self, ch: char) -> Result<(), Diagnostic> {
        if *self.cur() == Tok::Sym(ch) {
            self.advance();
            Ok(())
        } else {
            self.err(format!("expected '{ch}'"))
        }
    }
    fn eat_ident(&mut self) -> Result<String, Diagnostic> {
        if let Tok::Ident(s) = self.cur().clone() {
            self.advance();
            Ok(s)
        } else {
            self.err("expected identifier")
        }
    }
    fn const_word(&mut self, w: u32) -> u16 {
        for (i, c) in self.consts.iter().enumerate() {
            if *c == w {
                return i as u16;
            }
        }
        self.consts.push(w);
        (self.consts.len() - 1) as u16
    }
    fn push_const(&mut self, w: u32) {
        let idx = self.const_word(w);
        self.emit(fx_vm_op::PUSH_CONST);
        self.emit_u16(idx);
    }
    fn emit(&mut self, b: u8) {
        self.code.push(b);
    }
    fn emit_u16(&mut self, v: u16) {
        self.code.extend_from_slice(&v.to_le_bytes());
    }

    fn ty_from_ident(s: &str) -> Option<Ty> {
        Some(match s {
            "float" => Ty::Float,
            "vec2" => Ty::Vec2,
            "vec3" => Ty::Vec3,
            "vec4" => Ty::Vec4,
            "int" => Ty::Int,
            "fixed" => Ty::Fixed,
            "fixed8" => Ty::Fixed8,
            "fixed16" => Ty::Fixed16,
            "bool" => Ty::Bool,
            "void" => Ty::Void,
            "mat3" => Ty::Mat3,
            "mat4" => Ty::Mat4,
            _ => return None,
        })
    }

    /// Resolve a type name to a [`Ty`]: a primitive, or a user `struct` declared
    /// earlier in the program.
    fn resolve_ty(&self, s: &str) -> Option<Ty> {
        Self::ty_from_ident(s).or_else(|| self.struct_names.get(s).map(|&i| Ty::Struct(i)))
    }

    /// Slot width of any type, including composites (the authoritative width —
    /// see [`Ty::width`], which only knows primitives).
    fn ty_width(&self, ty: Ty) -> u8 {
        match ty {
            Ty::Struct(i) => self.structs[i as usize].width,
            Ty::Array(i) => {
                let a = self.arrays[i as usize];
                a.elem_w.saturating_mul(a.count)
            }
            other => other.width(),
        }
    }

    /// Register (or reuse) a fixed-size array type `elem[count]`.
    fn make_array(&mut self, elem: Ty, count: u32) -> Result<Ty, Diagnostic> {
        if count == 0 || count > 255 {
            return self.err("array length must be 1..255");
        }
        let elem_w = self.ty_width(elem);
        if elem_w == 0 {
            return self.err("cannot make an array of this type");
        }
        if elem_w as u32 * count > 255 {
            return self.err("array is too large (over 255 slots)");
        }
        // Dedup identical array types so `T[N]` used twice is one entry.
        for (i, a) in self.arrays.iter().enumerate() {
            if a.elem == elem && a.count == count as u8 {
                return Ok(Ty::Array(i as u16));
            }
        }
        let idx = self.arrays.len() as u16;
        self.arrays.push(ArrayInfo { elem, elem_w, count: count as u8 });
        Ok(Ty::Array(idx))
    }

    /// Allocate `w` contiguous `state` slots, erroring if that overflows the
    /// target VM's state array ([`Limits::state_slots`]).
    fn alloc_state(&mut self, w: u8) -> Result<u16, Diagnostic> {
        let slot = self.n_state;
        let end = slot as usize + w as usize;
        let cap = self.limits.state_slots;
        if end > cap {
            return self.err(format!("too many state variables (over the target's {cap} state slots)"));
        }
        self.n_state = end as u16;
        Ok(slot)
    }

    /// Emit a whole-range slot op (`LoadUniform` / `LoadState` / `StoreState` /
    /// `LoadLocal` / `StoreLocal`): the narrow form for a slot up to 255, else
    /// its wide (format 3) twin with a u16 slot. Locals are always narrow.
    fn emit_slot_op(&mut self, narrow: u8, slot: u16, n: u8) {
        use fx_vm_op::*;
        if slot <= u8::MAX as u16 {
            self.emit(narrow);
            self.emit(slot as u8);
        } else {
            self.emit(match narrow {
                LOAD_UNIFORM => LOAD_UNIFORM_W,
                LOAD_STATE => LOAD_STATE_W,
                STORE_STATE => STORE_STATE_W,
                _ => unreachable!("local slots are under 256"),
            });
            self.emit_u16(slot);
        }
        self.emit(n);
    }

    /// Emit an indexed state / local access, wide when the base is past 255.
    fn emit_idx_op(&mut self, narrow: u8, p: &Place) {
        use fx_vm_op::*;
        if p.base <= u8::MAX as u16 {
            self.emit(narrow);
            self.emit(p.base as u8);
        } else {
            self.emit(match narrow {
                LOAD_STATE_IDX => LOAD_STATE_IDX_W,
                STORE_STATE_IDX => STORE_STATE_IDX_W,
                _ => unreachable!("local slots are under 256"),
            });
            self.emit_u16(p.base);
        }
        self.emit(p.stride);
        self.emit(p.off);
        self.emit(p.width);
        self.emit(p.count);
    }

    /// Allocate `w` contiguous `local` slots, erroring on overflow (MAX_LOCALS).
    fn alloc_local(&mut self, w: u8) -> Result<u8, Diagnostic> {
        let slot = self.n_locals;
        let end = slot as usize + w as usize;
        if end > MAX_LOCALS {
            return self.err("too many locals (over the local slot budget)");
        }
        self.n_locals = end as u8;
        Ok(slot)
    }

    /// Record a named slot range for the FX debugger's symbol table.
    fn note_sym(&mut self, kind: &'static str, name: &str, slot: u16, width: u8) {
        let func = if kind == "state" {
            String::new()
        } else {
            self.cur_fn.clone()
        };
        self.dbg_syms.push(DebugSym {
            name: name.to_string(),
            kind,
            func,
            slot,
            width,
        });
    }

    /// Emit a `FillLocal` to zero-initialize `w` local slots at `slot` (array /
    /// struct locals; the VM no longer blanket-clears the scratch). `w ≤
    /// MAX_LOCALS ≤ 255`, so one op always suffices.
    fn fill_local(&mut self, slot: u8, w: u8) {
        if w > 0 {
            self.emit(fx_vm_op::FILL_LOCAL);
            self.emit(slot);
            self.emit(w);
        }
    }

    fn program(&mut self) -> Result<(), Diagnostic> {
        loop {
            match self.cur().clone() {
                Tok::Eof => break,
                Tok::Ident(kw) if kw == "uniform" => self.uniform_decl()?,
                Tok::Ident(kw) if kw == "state" => self.state_decl(false)?,
                Tok::Ident(kw) if kw == "shared" => {
                    self.advance(); // 'shared'
                    if !matches!(self.cur(), Tok::Ident(k) if k == "state") {
                        return self.err("`shared` qualifies a state declaration: `shared state float phase;`");
                    }
                    self.state_decl(true)?
                }
                Tok::Ident(kw) if kw == "export" => self.export_decl()?,
                Tok::Ident(kw) if kw == "buffer" => self.buffer_decl()?,
                Tok::Ident(kw) if kw == "texture" => self.texture_decl()?,
                Tok::Ident(kw) if kw == "struct" => self.struct_decl()?,
                Tok::Ident(kw) if Self::ty_from_ident(&kw).is_some() => self.func_decl()?,
                other => return self.err(format!("unexpected token {other:?}")),
            }
        }
        // A program is an EFFECT (shade) or a sensor DRIVER (poll, FUG-107),
        // never both; exports only make sense on a driver, and a driver takes no
        // uniforms (its manifest slot carries the export table instead).
        let is_driver = self.poll_entry != NO_ENTRY;
        if is_driver && self.shade_entry != NO_ENTRY {
            return self.err("a program is either an effect (shade) or a driver (poll), not both");
        }
        if is_driver && self.update_entry != NO_ENTRY {
            return self.err("a driver has no update(); do the work in poll()");
        }
        if is_driver && !self.imports.is_empty() {
            return self.err("group queries are not available in drivers");
        }
        if is_driver && !self.uniforms.is_empty() {
            return self.err("a driver takes no uniforms (publish values with `export`)");
        }
        if !is_driver && !self.exports.is_empty() {
            return self.err("`export` is only valid in a sensor driver; define `void poll()`");
        }
        if !is_driver && self.shade_entry == NO_ENTRY {
            return self.err("program must define `vec3 shade(Led led)` (or `void poll()` for a driver)");
        }
        self.emit_init_block()
    }

    // export float temperature "°C";   export vec3 imu_raw_accel;
    // A driver output poll() writes; backed by a state slot (scalar or vecN).
    fn export_decl(&mut self) -> Result<(), Diagnostic> {
        self.advance(); // 'export'
        let tyname = self.eat_ident()?;
        // `export trigger tap;`: a float counter poll() bumps with `fire(tap)`.
        let is_trigger = tyname == "trigger";
        let ty = if is_trigger {
            Ty::Float
        } else {
            Self::ty_from_ident(&tyname).ok_or_else(|| self.mkdiag("unknown type"))?
        };
        if !matches!(ty, Ty::Float | Ty::Int | Ty::Vec2 | Ty::Vec3 | Ty::Vec4) {
            return self.err("export must be float, int or vecN");
        }
        let name = self.eat_ident()?;
        let mut unit = String::new();
        if let Tok::Str(s) = self.cur().clone() {
            self.advance();
            unit = s;
        }
        // `export vec3 spin : topic "rock/spin";`: published under the topic (the pool entry,
        // and the mesh, docs/design/mesh-messaging.md §2.2) instead of the bare name.
        let mut topic = None;
        if *self.cur() == Tok::Sym(':') {
            self.advance();
            topic = self.parse_topic_clause(false)?.map(|(t, _)| t);
            if topic.is_none() {
                return self.err("an export's annotation is `: topic \"name\"`");
            }
        }
        self.expect_sym(';')?;
        if is_trigger && unit.is_empty() {
            unit = "trigger".to_string();
        }
        let slot = self.alloc_state(ty.width())?;
        self.note_sym("state", &name, slot, ty.width());
        self.syms.insert(name.clone(), Sym { kind: SymKind::State, slot, ty });
        // The pool and the mesh's topics carry floats, a state slot an int's raw bits: an int
        // export is published from a float copy, which poll() writes as it returns.
        let slot = if ty == Ty::Int {
            let copy = self.alloc_state(1)?;
            self.int_exports.push((slot, copy));
            copy
        } else {
            slot
        };
        self.exports.push(ExportInfo { name, ty, slot, unit, topic });
        Ok(())
    }

    /// Before poll()'s RET: the float copies the int exports are published from.
    fn emit_int_exports(&mut self) {
        for (slot, copy) in self.int_exports.clone() {
            self.emit_slot_op(fx_vm_op::LOAD_STATE, slot, 1);
            self.emit(fx_vm_op::I2F);
            self.emit_slot_op(fx_vm_op::STORE_STATE, copy, 1);
        }
    }

    fn at_ident(&self, k: &str) -> bool {
        matches!(self.cur(), Tok::Ident(i) if i == k)
    }

    /// An optional `topic "name"` clause (docs/design/mesh-messaging.md §2.3), with a
    /// trailing `age` where `allow_age` (a uniform reading the topic's age in seconds).
    fn parse_topic_clause(&mut self, allow_age: bool) -> Result<Option<(String, bool)>, Diagnostic> {
        if !self.at_ident("topic") {
            return Ok(None);
        }
        self.advance();
        let Tok::Str(name) = self.cur().clone() else {
            return self.err("`topic` takes a quoted name: `topic \"imu/quat\"`");
        };
        self.advance();
        let b = name.as_bytes();
        let ok = !b.is_empty()
            && b.len() <= TOPIC_NAME_MAX
            && b[0] != b'/'
            && b[b.len() - 1] != b'/'
            && b.iter().all(|&c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'_' || c == b'/');
        if !ok {
            return self.err(format!(
                "topic names are 1-{TOPIC_NAME_MAX} characters of a-z, 0-9, _ and / (not starting or ending in /)"
            ));
        }
        let age = allow_age && self.at_ident("age");
        if age {
            self.advance();
        }
        Ok(Some((name, age)))
    }

    // uniform float speed : 0..5 = 1.0;   uniform vec3 tint : color = vec3(..);
    // uniform bool x = false;   uniform int mode : {"a","b"} = 0;
    // uniform float x : -2.0 .. 2.0 = 0.0;   uniform vec3 dir : -1..1 = 0, 1, 0;
    // uniform int n : 0..8 step 2 = 4;   (a slider grid; default = the type's native step)
    // uniform vec3 p : vec3(-1,-1,0) .. vec3(1,1,2) = vec3(0);   uniform mat4 pose;
    // uniform mat3 xf : transform2d;   (a 2D affine; a plain mat3 is a 3D rotation/linear)
    fn uniform_decl(&mut self) -> Result<(), Diagnostic> {
        let first_line = self.lx_toks[self.p].1;
        self.advance(); // 'uniform'
        let tyname = self.eat_ident()?;
        if tyname == "trigger" {
            return self.trigger_uniform_decl(first_line);
        }
        let ty = Self::ty_from_ident(&tyname).ok_or_else(|| self.mkdiag("unknown type"))?;
        if matches!(ty, Ty::Void) {
            return self.err("a uniform cannot be void");
        }
        let name = self.eat_ident()?;
        let mut ui = default_ui(ty);
        let mut unit = String::new();
        let mut comp_range = None;
        let mut topic = None;
        if *self.cur() == Tok::Sym(':') {
            self.advance();
            // `: topic "name" [age]` alone, or after the UI annotation and unit.
            if !self.at_ident("topic") {
                let (u, cr) = self.parse_ui_annotation(ty)?;
                ui = u;
                comp_range = cr;
                // Optional unit string: `: 0..5 "m/s"` (or just `: "m/s"`).
                if let Tok::Str(u) = self.cur().clone() {
                    self.advance();
                    unit = u;
                }
            }
            topic = self.parse_topic_clause(true)?;
        }
        // default (optional for a matrix: identity)
        let mut default = if ty.is_mat() && *self.cur() == Tok::Sym(';') {
            mat_identity(ty.mat_n())
        } else if ui == UiKind::Direction && *self.cur() == Tok::Sym(';') {
            // A direction without a default points along +y (up on a pad).
            let mut d = vec![0.0; ty.width() as usize];
            d[1] = 1.0;
            d
        } else {
            self.expect_sym('=')?;
            self.parse_uniform_default(ty)?
        };
        if ui == UiKind::Direction {
            // Stored unit length, so every client starts on the sphere.
            let len = default.iter().map(|x| x * x).sum::<f32>().sqrt();
            if !(len > 1e-6) {
                return self.err("a direction's default must not be the zero vector");
            }
            default.iter_mut().for_each(|x| *x /= len);
        }
        self.expect_sym(';')?;
        let end_line = self.lx_toks[self.p.saturating_sub(1)].1;
        let doc = self.uniform_doc(first_line, end_line);
        let slot = self.n_uniform_slots;
        let cap = self.limits.uniform_slots;
        if slot as usize + ty.width() as usize > cap {
            return self.err(format!("too many uniforms (over the target's {cap} uniform slots)"));
        }
        self.n_uniform_slots += ty.width() as u16;
        self.syms.insert(
            name.clone(),
            Sym { kind: SymKind::Uniform, slot, ty },
        );
        self.uniforms.push(UniformInfo { name, ty, slot, ui, default, doc, unit, comp_range, topic });
        Ok(())
    }

    // uniform trigger tap;   uniform trigger tap "lid tap";
    // A float counter bound by name like any uniform (the uniform pool feeds a
    // driver's `export trigger` into it); `fired(tap)` in update() is true once
    // per change. Its last-seen count lives in a hidden state slot.
    fn trigger_uniform_decl(&mut self, first_line: u32) -> Result<(), Diagnostic> {
        let name = self.eat_ident()?;
        let mut unit = String::new();
        if let Tok::Str(u) = self.cur().clone() {
            self.advance();
            unit = u;
        }
        self.expect_sym(';')?;
        let end_line = self.lx_toks[self.p.saturating_sub(1)].1;
        let doc = self.uniform_doc(first_line, end_line);
        let slot = self.n_uniform_slots;
        let cap = self.limits.uniform_slots;
        if slot as usize + 1 > cap {
            return self.err(format!("too many uniforms (over the target's {cap} uniform slots)"));
        }
        self.n_uniform_slots += 1;
        let last = self.alloc_state(1)?;
        self.trigger_last.insert(name.clone(), last);
        self.syms.insert(name.clone(), Sym { kind: SymKind::Uniform, slot, ty: Ty::Float });
        self.uniforms.push(UniformInfo {
            name,
            ty: Ty::Float,
            slot,
            ui: UiKind::Trigger,
            default: vec![0.0],
            doc,
            unit,
            comp_range: None,
            topic: None,
        });
        Ok(())
    }

    // fired(tap): did the trigger move since the last frame (update() only)?
    // fire(tap): bump an `export trigger` (a driver's poll()).
    fn trigger_call(&mut self, name: &str) -> Result<Ty, Diagnostic> {
        use fx_vm_op::*;
        let arg = self.eat_ident()?;
        self.expect_sym(')')?;
        if name == "fired" {
            if self.in_per_led_code() {
                return self.err("fired() is only valid in update() (a trigger fires once per frame, not per LED)");
            }
            let Some(&last) = self.trigger_last.get(&arg) else {
                return self.err(format!("fired() needs a `uniform trigger`; '{arg}' is not one"));
            };
            let slot = self.syms[&arg].slot;
            // count != last  ->  bool;  then last = count.
            self.emit_slot_op(LOAD_UNIFORM, slot, 1);
            self.emit_slot_op(LOAD_STATE, last, 1);
            self.emit(CMP);
            self.emit(5);
            self.emit_slot_op(LOAD_UNIFORM, slot, 1);
            self.emit_slot_op(STORE_STATE, last, 1);
            return Ok(Ty::Bool);
        }
        let Some(e) = self.exports.iter().find(|e| e.name == arg && e.unit == "trigger") else {
            return self.err(format!("fire() needs an `export trigger`; '{arg}' is not one"));
        };
        let slot = e.slot;
        self.emit_slot_op(LOAD_STATE, slot, 1);
        self.push_const(1.0f32.to_bits());
        self.emit(ADD);
        self.emit(1);
        self.emit_slot_op(STORE_STATE, slot, 1);
        Ok(Ty::Void)
    }

    /// `phase_step(ph, speed);` (D-678): advance the scalar state phase `ph` by
    /// `dt * speed` turns, wrapped to [0, 1), EXACTLY. `speed` (turns per second)
    /// is quantized once to Q16.16; after that nothing rounds: the phase is a
    /// Q0.32 fraction of a turn whose top bits are `ph` and whose low bits ride
    /// in a hidden state slot, stepped by the wrapping product `dt_fix *
    /// speed_fix` (fx_vm::phase_step). On the shared time base `dt_fix` is whole
    /// ticks that telescope, so the phase is `speed * shared time` to the bit, at
    /// any frame rate and for any uptime. `ph` stays a plain `float`/`fixed`
    /// state the effect reads (and may reset) as usual.
    ///
    /// Emits: <speed as Q16.16> ; LoadCtxFix dt ; PhaseStep frac, slot, hidden.
    ///
    /// `sync` = `phase_sync(ph, speed);` (D-684): the same step while the
    /// effect clock runs on (`Frame::ticks` continues by `dt`), and a re-seed to
    /// `speed * ticks` (the shared elapsed time) whenever it doesn't, so a
    /// fixture that joins mid-show lands exactly on the phase of the ones that
    /// ran all along. A second hidden slot keeps the last tick count.
    ///
    /// Emits: <speed as Q16.16> ; LoadCtxFix dt ; PhaseSync frac, slot, hidden, last.
    fn phase_step_call(&mut self, sync: bool) -> Result<Ty, Diagnostic> {
        use fx_vm_op::*;
        let fname = if sync { "phase_sync" } else { "phase_step" };
        if self.in_per_led_code() {
            return self.err(format!("{fname}() is only valid in update() / init(): it advances a state phase once per frame"));
        }
        let usage = format!("{fname}(ph, speed) needs a scalar `state float` / `state fixed` (or fixed16/fixed8) variable name, then the speed in turns per second");
        let arg = match self.cur().clone() {
            Tok::Ident(id) => id,
            _ => return self.err(usage),
        };
        let Some(sym) = self.syms.get(&arg).cloned() else {
            return self.err(format!("{fname}(): unknown variable '{arg}'"));
        };
        if !matches!(sym.kind, SymKind::State) {
            return self.err(format!("{fname}(): '{arg}' is not a `state` variable. {usage}"));
        }
        let frac = match sym.ty {
            Ty::Float => fx_vm_phase_f32(),
            Ty::Fixed => 16,
            Ty::Fixed16 => 14,
            Ty::Fixed8 => 6,
            _ => return self.err(format!("{fname}(): '{arg}' must be a scalar float or fixed state. {usage}")),
        };
        self.advance();
        if *self.cur() != Tok::Sym(',') {
            return self.err(format!("{fname}(): pass the state variable itself, then a comma and the speed. {usage}"));
        }
        self.advance();
        let st = self.expr()?;
        if !st.is_scalar() || st == Ty::Bool {
            return self.err(format!("{fname}(): the speed must be a number (turns per second)"));
        }
        self.coerce(st, Ty::Fixed)?;
        self.expect_sym(')')?;
        let hidden = match self.phase_hidden.get(&arg) {
            Some(&h) => h,
            None => {
                let h = self.alloc_state(1)?;
                // A shared phase hands its low bits over too (when they fit the
                // footer's u8 slots; else the rejoin just takes `ph` itself).
                if self.shared_state.iter().any(|&(s, w)| s == sym.slot && w == 1) && h <= u8::MAX as u16 {
                    self.shared_state.push((h, 1));
                }
                self.phase_hidden.insert(arg.clone(), h);
                h
            }
        };
        // dt as whole Q16.16 ticks: the frame mirror, not the per-LED cache (so
        // no FLAG_USES_CTXFIX: the host fills `dt_fix` every frame regardless).
        self.emit(LOAD_CTX_FIX);
        self.emit(fx_ctx::DT);
        self.emit(0);
        self.emit(16);
        if sync {
            // The clock's last tick count: per fixture, never shared (a mesh
            // rejoin hands over the phase; this fixture's clock decides whether
            // it ran on).
            let last = match self.phase_last.get(&arg) {
                Some(&l) => l,
                None => {
                    let l = self.alloc_state(1)?;
                    self.phase_last.insert(arg.clone(), l);
                    l
                }
            };
            self.emit(PHASE_SYNC);
            self.emit(frac);
            self.emit_u16(sym.slot);
            self.emit_u16(hidden);
            self.emit_u16(last);
            self.uses_phase_sync = true;
        } else {
            self.emit(PHASE_STEP);
            self.emit(frac);
            self.emit_u16(sym.slot);
            self.emit_u16(hidden);
            self.uses_phase_step = true;
        }
        // The phase is bounded and integrated: whatever fed the speed, it is no
        // longer a rate-times-time product (lint).
        self.lint.vars.insert(arg, lint::Taint::default());
        self.lint.taint = lint::Taint::default();
        Ok(Ty::Void)
    }

    /// A uniform's doc string: the comment trailing its declaration on the end
    /// line, else the block of own-line comments directly above its first line.
    fn uniform_doc(&self, first_line: u32, end_line: u32) -> String {
        if let Some((_, _, t)) = self.comments.iter().find(|(l, own, _)| *l == end_line && !own) {
            return t.clone();
        }
        let mut lines = Vec::new();
        let mut want = first_line;
        while want > 1 {
            want -= 1;
            match self.comments.iter().find(|(l, own, _)| *l == want && *own) {
                Some((_, _, t)) => lines.push(t.as_str()),
                None => break,
            }
        }
        lines.reverse();
        lines.join(" ").trim().to_string()
    }

    /// A numeric literal with an optional leading `-` (range bounds, defaults).
    fn eat_signed_num(&mut self) -> Option<f32> {
        let neg = *self.cur() == Tok::Sym('-');
        let at = if neg { self.p + 1 } else { self.p };
        match self.lx_toks.get(at).map(|t| &t.0) {
            Some(Tok::Num(v, _)) => {
                let v = *v;
                self.p = at;
                self.advance();
                Some(if neg { -v } else { v })
            }
            _ => None,
        }
    }

    /// `vecN(a, b, ...)` of signed numeric literals (a per-component range bound);
    /// a single value broadcasts to every component.
    fn parse_vec_literal(&mut self, ty: Ty) -> Result<Vec<f32>, Diagnostic> {
        let w = ty.width() as usize;
        match self.cur().clone() {
            Tok::Ident(c) if Self::ty_from_ident(&c) == Some(ty) => self.advance(),
            _ => {
                let tn = ty_name(ty);
                return self.err(format!("expected {tn}(...) for a per-component range of a {tn} uniform"));
            }
        };
        self.expect_sym('(')?;
        let mut vals = Vec::new();
        loop {
            match self.eat_signed_num() {
                Some(v) => vals.push(v),
                None => return self.err("expected a number in the range bound"),
            }
            if *self.cur() == Tok::Sym(',') {
                self.advance();
            } else {
                break;
            }
        }
        self.expect_sym(')')?;
        if vals.len() == 1 {
            vals = vec![vals[0]; w];
        }
        if vals.len() != w {
            return self.err(format!("range bound needs {w} components, got {}", vals.len()));
        }
        Ok(vals)
    }

    /// The `: ...` UI annotation of a uniform: `color`, a dropdown `{"a","b"}`, or
    /// a numeric range `lo .. hi` (signed). On a vector a scalar range applies to
    /// every component; `vecN(..) .. vecN(..)` gives each its own (returned as the
    /// per-component range beside a slider over the envelope). A ranged vector is
    /// a numeric slider, never a colour; a ranged matrix is a `Matrix`.
    /// `vector [range] [step N]` / `direction` on a vec2/vec3 pick the vector
    /// pad / direction dial (D-541 PR 4; format 2).
    fn parse_ui_annotation(&mut self, ty: Ty) -> Result<(UiKind, Option<(Vec<f32>, Vec<f32>)>), Diagnostic> {
        match self.cur().clone() {
            Tok::Ident(k) if k == "vector" || k == "direction" => {
                if !matches!(ty, Ty::Vec2 | Ty::Vec3) {
                    return self.err(format!(
                        "`{k}` is for a vec2 or vec3 uniform (a vec4 or scalar takes a range: `: -1..1`)"
                    ));
                }
                self.advance();
                if k == "direction" {
                    return Ok((UiKind::Direction, None));
                }
                // `vector` alone is -1..1 on every axis; else the same range
                // forms as a slider (scalar or per-component, optional step).
                let ranged = match self.cur() {
                    Tok::Num(..) | Tok::Sym('-') => true,
                    Tok::Ident(c) => Self::ty_from_ident(c) == Some(ty),
                    _ => false,
                };
                if !ranged {
                    let step = self.parse_step_annotation(ty)?;
                    return Ok((UiKind::Vector { min: -1.0, max: 1.0, step }, None));
                }
                match self.parse_ui_annotation(ty)? {
                    (UiKind::Slider { min, max, step }, cr) => Ok((UiKind::Vector { min, max, step }, cr)),
                    _ => self.err("expected a range after `vector` (`: vector -1..1`)"),
                }
            }
            Tok::Ident(k) if k == "transform2d" => {
                if ty != Ty::Mat3 {
                    return self.err(
                        "`transform2d` is for a mat3 uniform (a 2D affine transform); a mat4 is already a 3D transform",
                    );
                }
                self.advance();
                // An optional range, as for any matrix (`: transform2d -10 .. 10`).
                match self.cur() {
                    Tok::Num(..) | Tok::Sym('-') => match self.parse_ui_annotation(ty)? {
                        (UiKind::Matrix { min, max }, _) => Ok((UiKind::Transform2d { min, max }, None)),
                        _ => self.err("expected a range after `transform2d` (`: transform2d -10 .. 10`)"),
                    },
                    _ => Ok((UiKind::Transform2d { min: -MAT_DEFAULT_RANGE, max: MAT_DEFAULT_RANGE }, None)),
                }
            }
            Tok::Ident(k) if k == "color" => {
                if ty.is_mat() {
                    return self.err("a matrix uniform cannot be a colour; give it a range (`: -1..1`) or none");
                }
                self.advance();
                Ok((UiKind::Color, None))
            }
            Tok::Sym('{') => {
                self.advance();
                let mut opts = Vec::new();
                loop {
                    if let Tok::Str(s) = self.cur().clone() {
                        self.advance();
                        opts.push(s);
                    } else {
                        return self.err("expected \"option\"");
                    }
                    if *self.cur() == Tok::Sym(',') {
                        self.advance();
                    } else {
                        break;
                    }
                }
                self.expect_sym('}')?;
                Ok((UiKind::Dropdown(opts), None))
            }
            Tok::Ident(c) if ty.is_vec() && Self::ty_from_ident(&c).is_some() => {
                let lo = self.parse_vec_literal(ty)?;
                if *self.cur() != Tok::Range {
                    return self.err("expected '..' in range");
                }
                self.advance();
                let hi = self.parse_vec_literal(ty)?;
                if lo.iter().zip(&hi).any(|(a, b)| a > b) {
                    return self.err("range min must not exceed max (per component)");
                }
                let mn = lo.iter().cloned().fold(f32::INFINITY, f32::min);
                let mx = hi.iter().cloned().fold(f32::NEG_INFINITY, f32::max);
                let step = self.parse_step_annotation(ty)?;
                Ok((UiKind::Slider { min: mn, max: mx, step }, Some((lo, hi))))
            }
            Tok::Num(..) | Tok::Sym('-') => {
                let Some(lo) = self.eat_signed_num() else {
                    return self.err("expected range min");
                };
                if *self.cur() != Tok::Range {
                    return self.err("expected '..' in range");
                }
                self.advance();
                let Some(hi) = self.eat_signed_num() else {
                    return self.err("expected range max");
                };
                if lo > hi {
                    return self.err("range min must not exceed max");
                }
                if ty.is_mat() {
                    return Ok((UiKind::Matrix { min: lo, max: hi }, None));
                }
                let step = self.parse_step_annotation(ty)?;
                Ok((UiKind::Slider { min: lo, max: hi, step }, None))
            }
            _ => Ok((default_ui(ty), None)),
        }
    }

    /// The optional `step N` after a slider range (`uniform float n : 0..8 step
    /// 1 = 2;`): the UI grid the editor, MIDI and the keypoint blend snap to.
    /// Without it the slider has the uniform's native precision
    /// ([`native_step`]): continuous (0) for a float, 1 for an int, the LSB for
    /// a fixed type. `step 0` asks for continuous explicitly.
    fn parse_step_annotation(&mut self, ty: Ty) -> Result<f32, Diagnostic> {
        if !matches!(self.cur(), Tok::Ident(k) if k == "step") {
            return Ok(native_step(ty));
        }
        self.advance();
        let Some(step) = self.eat_signed_num() else {
            return self.err("expected a number after `step`");
        };
        if !step.is_finite() || step < 0.0 {
            return self.err("`step` must be 0 (continuous) or positive");
        }
        if ty == Ty::Int && step.fract() != 0.0 {
            return self.err("an int uniform's `step` must be a whole number");
        }
        Ok(step)
    }

    fn parse_uniform_default(&mut self, ty: Ty) -> Result<Vec<f32>, Diagnostic> {
        let w = ty.width() as usize;
        let vals = match self.cur().clone() {
            Tok::Ident(b) if b == "true" || b == "false" => {
                self.advance();
                return Ok(vec![if b == "true" { 1.0 } else { 0.0 }]);
            }
            Tok::Num(..) | Tok::Sym('-') => {
                // A bare (signed) number. For a vecN/matN uniform, also accept a
                // comma-list (`= 0.2, 0.6, 1.0`) or broadcast a lone scalar (`=
                // 0.5`), so `uniform vec3 tint : color = 0.2, 0.6, 1.0;` works
                // without the `vec3(...)` wrapper (natural for colors). A lone
                // scalar on a matrix is its diagonal (GLSL `mat4(s)`).
                let Some(v) = self.eat_signed_num() else {
                    return self.err("expected default value");
                };
                let mut vals = vec![v];
                if w > 1 {
                    while *self.cur() == Tok::Sym(',') {
                        self.advance();
                        match self.eat_signed_num() {
                            Some(x) => vals.push(x),
                            None => return self.err("expected number in default"),
                        }
                    }
                }
                vals
            }
            Tok::Ident(ctor) if Self::ty_from_ident(&ctor).is_some() => {
                // vecN(a,b,c) / matN(...)
                self.advance();
                self.expect_sym('(')?;
                let mut vals = Vec::new();
                loop {
                    match self.eat_signed_num() {
                        Some(v) => vals.push(v),
                        None => return self.err("expected number in default"),
                    }
                    if *self.cur() == Tok::Sym(',') {
                        self.advance();
                    } else {
                        break;
                    }
                }
                self.expect_sym(')')?;
                vals
            }
            _ => return self.err("expected default value"),
        };
        if ty.is_mat() {
            return match vals.len() {
                1 => {
                    let mut m = mat_identity(ty.mat_n());
                    m.iter_mut().for_each(|x| *x *= vals[0]);
                    Ok(m)
                }
                n if n == w => Ok(vals),
                n => self.err(format!("a {} default needs 1 (diagonal) or {w} values (column-major), got {n}", ty_name(ty))),
            };
        }
        if vals.len() == 1 && w > 1 {
            return Ok(vec![vals[0]; w]);
        }
        Ok(vals)
    }

    // struct Agent { float pos; vec3 col; };  (fields: scalar/vec/nested struct)
    fn struct_decl(&mut self) -> Result<(), Diagnostic> {
        self.advance(); // 'struct'
        let name = self.eat_ident()?;
        if self.struct_names.contains_key(&name) || Self::ty_from_ident(&name).is_some() {
            return self.err("duplicate type name");
        }
        self.expect_sym('{')?;
        let mut fields: Vec<StructField> = Vec::new();
        let mut off: u8 = 0;
        while *self.cur() != Tok::Sym('}') && *self.cur() != Tok::Eof {
            let ftyname = self.eat_ident()?;
            let fty = self
                .resolve_ty(&ftyname)
                .ok_or_else(|| self.mkdiag("unknown field type"))?;
            // Arrays inside structs would need a second dynamic index in access
            // paths (agents[i].trail[j]); out of scope for now.
            if matches!(fty, Ty::Array(_)) {
                return self.err("array fields in structs are not supported yet");
            }
            if matches!(fty, Ty::Void) {
                return self.err("a struct field cannot be void");
            }
            let fname = self.eat_ident()?;
            if fields.iter().any(|f| f.name == fname) {
                return self.err("duplicate struct field");
            }
            self.expect_sym(';')?;
            let w = self.ty_width(fty);
            fields.push(StructField { name: fname, ty: fty, offset: off });
            off = off
                .checked_add(w)
                .ok_or_else(|| self.mkdiag("struct is too large (over 255 slots)"))?;
        }
        self.expect_sym('}')?;
        if *self.cur() == Tok::Sym(';') {
            self.advance(); // optional trailing ';'
        }
        if fields.is_empty() {
            return self.err("a struct must have at least one field");
        }
        let idx = self.structs.len() as u16;
        self.structs.push(StructInfo { name: name.clone(), fields, width: off });
        self.struct_names.insert(name, idx);
        Ok(())
    }

    // state float phase;   state Agent agents[16];   (arrays allowed here)
    /// `state T name;`, or `shared state T name;` (`shared`): a mesh rejoin copies a
    /// shared declaration from the gateway's VM (docs/design/fx-mesh-state-and-agents.md);
    /// plain state is this fixture's own and starts from zero.
    fn state_decl(&mut self, shared: bool) -> Result<(), Diagnostic> {
        self.advance(); // 'state'
        let tyname = self.eat_ident()?;
        let base_ty = self
            .resolve_ty(&tyname)
            .ok_or_else(|| self.mkdiag("unknown type"))?;
        let name = self.eat_ident()?;
        let ty = self.maybe_array_suffix(base_ty)?;
        // `state float x = 0.5;` (D-500): the initialiser is compiled later,
        // into the init block that runs once before the first update().
        let init_at = if *self.cur() == Tok::Sym('=') {
            if matches!(ty, Ty::Struct(_) | Ty::Array(_)) {
                return self.err("only a scalar, vector or matrix `state` can have an initial value; set arrays and structs in `void init()`");
            }
            self.advance();
            let at = self.p;
            self.skip_to_semicolon()?;
            Some(at)
        } else {
            None
        };
        self.expect_sym(';')?;
        let w = self.ty_width(ty);
        let slot = self.alloc_state(w)?;
        if shared {
            if slot as usize + w as usize > u8::MAX as usize {
                return self.err("shared state must sit in the first 255 state slots: declare it before other state");
            }
            self.shared_state.push((slot, w));
        }
        self.note_sym("state", &name, slot, w);
        if let Some(at) = init_at {
            self.state_inits.push((slot, ty, at, name.clone()));
        }
        self.syms.insert(name, Sym { kind: SymKind::State, slot, ty });
        Ok(())
    }

    /// Skip an expression's tokens up to (not including) the `;` that ends it
    /// at bracket depth 0 — a state initialiser, compiled later.
    fn skip_to_semicolon(&mut self) -> Result<(), Diagnostic> {
        let start = self.p;
        let mut depth = 0i32;
        loop {
            match self.cur() {
                Tok::Eof => return self.err("expected ';'"),
                Tok::Sym(';') if depth == 0 => break,
                Tok::Sym('(' | '[' | '{') => depth += 1,
                Tok::Sym(')' | ']' | '}') => {
                    depth -= 1;
                    if depth < 0 {
                        return self.err("expected ';'");
                    }
                }
                _ => {}
            }
            self.advance();
        }
        if self.p == start {
            return self.err("expected an initial value after '='");
        }
        Ok(())
    }

    /// Skip a `{ ... }` block (the cursor on its `{`), through the matching `}`.
    fn skip_braced(&mut self) -> Result<(), Diagnostic> {
        let mut depth = 0i32;
        loop {
            match self.cur() {
                Tok::Eof => return self.err("expected '}'"),
                Tok::Sym('{') => depth += 1,
                Tok::Sym('}') => {
                    depth -= 1;
                    if depth == 0 {
                        self.advance();
                        return Ok(());
                    }
                }
                _ => {}
            }
            self.advance();
        }
    }

    /// The init block (D-500): the program's real update() (or a driver's
    /// poll()) entry becomes
    ///
    /// ```text
    /// E:  LoadState done 1    ; hidden flag, 0 when the state is fresh
    ///     BrFalse I
    /// U:  Jmp update          ; (Ret 0 when there is no update())
    /// I:  PushConst 1; StoreState done 1
    /// S:  state initial values, in declaration order (constants, D-506)
    ///     init() body         ; its `return;` jumps to R
    /// R:  LoadState done 1
    ///     BrFalse X
    ///     Jmp update          ; (Ret 0)
    /// X:  Ret 0               ; entered at S by the host: stop here
    /// ```
    ///
    /// The `.fxb` carries [`FLAG_INIT`]: a host runs from `S` (with `done`
    /// still 0, so it stops at `X`) when it loads the effect
    /// (`fx_vm::Vm::run_init`, which then sets `done`), so init happens at load, before anything
    /// else touches the state (a mesh catch-up's `shared state` restore must win
    /// over it). A host that doesn't (older firmware, a bare `run_update`) still
    /// gets it from the guard on its first update(), so every execution path
    /// that runs the bytecode (VM, JIT, preview, old firmware) initialises once.
    /// Steady state costs three ops per frame. The flag is set first, so an init
    /// that blows the instruction budget is not retried every frame (the effect
    /// keeps running).
    fn emit_init_block(&mut self) -> Result<(), Diagnostic> {
        use fx_vm_op::*;
        if self.state_inits.is_empty() && self.init_body.is_none() {
            return Ok(());
        }
        let is_driver = self.poll_entry != NO_ENTRY;
        let target = if is_driver { self.poll_entry } else { self.update_entry };
        let save_p = self.p;
        self.cur_fn = "init".to_string();
        self.cur_fn_is_entry = false;
        self.mat_scratch = None;
        let done = self.alloc_state(1)?;
        let entry = self.code.len() as u16;
        self.emit_slot_op(LOAD_STATE, done, 1);
        self.emit(BR_FALSE);
        let patch_init = self.code.len();
        self.emit_u16(0);
        self.emit_continue(target);
        let rel = (self.code.len() as isize - (patch_init + 2) as isize) as i16;
        self.code[patch_init..patch_init + 2].copy_from_slice(&rel.to_le_bytes());
        // I: done = 1 (the lazy path), then S.
        self.push_const(1.0f32.to_bits());
        self.emit_slot_op(STORE_STATE, done, 1);
        for (slot, ty, at, name) in self.state_inits.clone() {
            self.p = at;
            self.const_init = true;
            let r = self.expr().and_then(|t| self.coerce(t, ty));
            self.const_init = false;
            r?;
            let taint = std::mem::take(&mut self.lint.taint);
            self.lint.vars.insert(name, taint);
            let w = self.ty_width(ty);
            self.emit_slot_op(STORE_STATE, slot, w);
        }
        if let Some(at) = self.init_body {
            self.p = at;
            self.expect_sym('{')?;
            self.init_returns = Some(Vec::new());
            let r = self.block(Ty::Void).and_then(|_| self.expect_sym('}'));
            let returns = self.init_returns.take().unwrap_or_default();
            r?;
            for patch in returns {
                let rel = (self.code.len() as isize - (patch + 2) as isize) as i16;
                self.code[patch..patch + 2].copy_from_slice(&rel.to_le_bytes());
            }
            self.syms.retain(|_, s| !matches!(s.kind, SymKind::Local));
            let syms = &self.syms;
            self.lint.vars.retain(|n, _| syms.contains_key(n));
        }
        // R: continue into update() on the lazy path; stop when entered at S.
        self.emit_slot_op(LOAD_STATE, done, 1);
        self.emit(BR_FALSE);
        let patch_x = self.code.len();
        self.emit_u16(0);
        self.emit_continue(target);
        let rel = (self.code.len() as isize - (patch_x + 2) as isize) as i16;
        self.code[patch_x..patch_x + 2].copy_from_slice(&rel.to_le_bytes());
        self.emit(RET);
        self.emit(0);
        if is_driver {
            self.poll_entry = entry;
        } else {
            self.update_entry = entry;
        }
        self.has_init = true;
        self.p = save_p;
        Ok(())
    }

    /// D-506: a `state` initial value is a compile-time constant (literals,
    /// constant maths over them, vector/matrix constructors and casts). This is
    /// the error for the input `id` (the token at `at`) it read instead.
    fn not_constant<T>(&self, at: usize, what: String) -> Result<T, Diagnostic> {
        let (_, line, col) = &self.lx_toks[at.min(self.lx_toks.len() - 1)];
        Err(Diagnostic {
            line: *line,
            col: *col,
            msg: format!(
                "a state's initial value must be a compile-time constant, and {what}; \
                 set it in `void init() {{ ... }}` instead (init() may read uniforms, time and state)"
            ),
        })
    }

    /// Why identifier `id` (not a call) is not a compile-time constant.
    fn non_const_ident(&self, id: &str) -> String {
        match id {
            "time" | "dt" | "frame" => format!("`{id}` changes every frame"),
            "led" | "imu" | "room" => format!("`{id}.*` is not known at compile time"),
            _ => match self.syms.get(id).map(|s| s.kind) {
                Some(SymKind::Uniform) => format!("`{id}` is a uniform"),
                Some(SymKind::State) => format!("`{id}` is a state (initial values can't read state)"),
                Some(SymKind::Buffer) => format!("`{id}` is a buffer"),
                Some(SymKind::Local) => format!("`{id}` is a variable"),
                None => format!("`{id}` is not a constant"),
            },
        }
    }

    /// The init block's exit: jump into the program's own update() / poll(), or
    /// return from update() when the program has none.
    fn emit_continue(&mut self, target: u16) {
        if target == NO_ENTRY {
            self.emit(fx_vm_op::RET);
            self.emit(0);
        } else {
            self.emit(fx_vm_op::JMP);
            let rel = (target as isize - (self.code.len() + 2) as isize) as i16;
            self.emit_u16(rel as u16);
        }
    }

    /// Resolve a buffer/texture element type name to its on-stack element type,
    /// component count, and default packed storage precision (FUG-10). Narrow
    /// element types (`fixed8`/`fixed16`) read back as those first-class types;
    /// `int8`/`int16` are storage specifiers that read back as `int`. `None` if
    /// the name isn't a valid element type.
    fn buffer_elem(name: &str) -> Option<(Ty, u8, u8)> {
        Some(match name {
            "float" => (Ty::Float, 1, comp::F32),
            "vec2" => (Ty::Vec2, 2, comp::F32),
            "vec3" => (Ty::Vec3, 3, comp::F32),
            "vec4" => (Ty::Vec4, 4, comp::F32),
            "int" => (Ty::Int, 1, comp::I32),
            "fixed" => (Ty::Fixed, 1, comp::I32), // Q16.16 rides in the i32 word
            "fixed16" => (Ty::Fixed16, 1, comp::FIX16),
            "fixed8" => (Ty::Fixed8, 1, comp::FIX8),
            "int16" => (Ty::Int, 1, comp::I16), // narrow storage, int on the stack
            "int8" => (Ty::Int, 1, comp::I8),
            _ => return None,
        })
    }

    /// Parse an optional `: fixed8` / `: fixed16` storage annotation that
    /// compresses a float/vec buffer element (default `comp` is `F32`). Only
    /// valid on a float/vec element — a narrow element type already fixes its
    /// storage. Returns the (possibly overridden) component precision.
    fn buffer_storage_annotation(&mut self, elem_ty: Ty, default_comp: u8) -> Result<u8, Diagnostic> {
        if *self.cur() != Tok::Sym(':') {
            return Ok(default_comp);
        }
        self.advance(); // ':'
        let ann = self.eat_ident()?;
        if !matches!(elem_ty, Ty::Float | Ty::Vec2 | Ty::Vec3 | Ty::Vec4) {
            return self.err("a storage annotation only applies to a float/vec element");
        }
        match ann.as_str() {
            "fixed16" => Ok(comp::FIX16F),
            "fixed8" => Ok(comp::FIX8F),
            _ => self.err("storage annotation must be `fixed8` or `fixed16`"),
        }
    }

    // buffer vec3 trail;   — a hidden LED-arity buffer (one `elem` per LED,
    // persisted across frames in the VM arena; sized to led_count at run time).
    // Element is a scalar/vec, optionally narrow (`buffer fixed8 t;`) or
    // compressed (`buffer vec3 c : fixed8;` packs vec3 to 3 bytes/LED). Access is
    // `trail[i]` (read) and `trail[i] = v;` (write), i an int LED index.
    fn buffer_decl(&mut self) -> Result<(), Diagnostic> {
        self.advance(); // 'buffer'
        let tyname = self.eat_ident()?;
        let (elem_ty, elem, comp0) =
            Self::buffer_elem(&tyname).ok_or_else(|| self.mkdiag("buffer element must be numeric: float/int/fixed/fixed8/fixed16/int8/int16/vec2/vec3/vec4"))?;
        let name = self.eat_ident()?;
        let comp = self.buffer_storage_annotation(elem_ty, comp0)?;
        self.expect_sym(';')?;
        if self.buffers.len() >= 255 {
            return self.err("too many buffers (max 255)");
        }
        let id = self.buffers.len() as u8;
        self.buffers.push(BufferInfo { kind: 0, elem, comp, w: 0, h: 0 });
        self.note_sym("buffer", &name, id.into(), 0);
        self.syms.insert(name, Sym { kind: SymKind::Buffer, slot: id.into(), ty: elem_ty });
        Ok(())
    }

    // texture vec3 img(64, 64);  — a hidden WxH 2D texture (kind 1). Read via
    // sample(img, uv) (bilinear, always float) or flat img[i]; write via
    // paint(img, uv, c) or flat img[i] = c. Element may be narrow/compressed like
    // a buffer (`texture vec3 img(64,64) : fixed8;` quarters the texture RAM).
    fn texture_decl(&mut self) -> Result<(), Diagnostic> {
        self.advance(); // 'texture'
        let tyname = self.eat_ident()?;
        let (elem_ty, elem, comp0) =
            Self::buffer_elem(&tyname).ok_or_else(|| self.mkdiag("texture element must be numeric: float/int/fixed/fixed8/fixed16/int8/int16/vec2/vec3/vec4"))?;
        let name = self.eat_ident()?;
        self.expect_sym('(')?;
        let w = self.eat_uint("texture width")?;
        self.expect_sym(',')?;
        let h = self.eat_uint("texture height")?;
        self.expect_sym(')')?;
        let comp = self.buffer_storage_annotation(elem_ty, comp0)?;
        self.expect_sym(';')?;
        if w == 0 || w > 1024 || h == 0 || h > 1024 {
            return self.err("texture dimensions must be 1..1024");
        }
        if self.buffers.len() >= 255 {
            return self.err("too many buffers/textures (max 255)");
        }
        let id = self.buffers.len() as u8;
        self.buffers.push(BufferInfo { kind: 1, elem, comp, w: w as u16, h: h as u16 });
        self.note_sym("buffer", &name, id.into(), 0);
        self.syms.insert(name, Sym { kind: SymKind::Buffer, slot: id.into(), ty: elem_ty });
        Ok(())
    }

    /// Eat a non-negative integer literal (for texture dimensions).
    fn eat_uint(&mut self, what: &str) -> Result<u32, Diagnostic> {
        match *self.cur() {
            Tok::Num(v, true) if v >= 0.0 => {
                self.advance();
                Ok(v as u32)
            }
            _ => self.err(format!("{what} must be a non-negative integer literal")),
        }
    }

    /// If the next token is `[`, parse `[N]` and wrap `base` in an array type;
    /// otherwise return `base` unchanged.
    fn maybe_array_suffix(&mut self, base: Ty) -> Result<Ty, Diagnostic> {
        if *self.cur() != Tok::Sym('[') {
            return Ok(base);
        }
        self.advance(); // '['
        let n = match *self.cur() {
            Tok::Num(v, true) => {
                self.advance();
                v as u32
            }
            _ => return self.err("array length must be an integer literal"),
        };
        self.expect_sym(']')?;
        self.make_array(base, n)
    }

    fn func_decl(&mut self) -> Result<(), Diagnostic> {
        let ret_ty = Self::ty_from_ident(&self.eat_ident()?).unwrap();
        let name = self.eat_ident()?;
        if name == "init" {
            return self.init_decl(ret_ty);
        }
        self.cur_fn = name.clone();
        self.mat_scratch = None;
        self.expect_sym('(')?;
        // params: `type name, ...`; the special `Led led` (shade) is the ctx
        // namespace, not a real local.
        let mut param_tys: Vec<Ty> = Vec::new();
        let mut param_syms: Vec<(String, u8, Ty)> = Vec::new();
        if *self.cur() != Tok::Sym(')') {
            loop {
                let pty_name = self.eat_ident()?;
                if pty_name == "Led" {
                    let _ = self.eat_ident()?; // `led`
                } else {
                    let pty = Self::ty_from_ident(&pty_name)
                        .ok_or_else(|| self.mkdiag("unknown parameter type"))?;
                    let pname = self.eat_ident()?;
                    let slot = self.n_locals;
                    self.n_locals += pty.width();
                    self.note_sym("param", &pname, slot.into(), pty.width());
                    param_tys.push(pty);
                    param_syms.push((pname, slot, pty));
                }
                if *self.cur() == Tok::Sym(',') {
                    self.advance();
                } else {
                    break;
                }
            }
        }
        self.expect_sym(')')?;
        let is_entry = name == "update" || name == "shade" || name == "poll";
        let entry = self.code.len() as u16;
        if !is_entry {
            self.funcs.insert(
                name.clone(),
                FuncInfo { entry, params: param_tys, ret: ret_ty },
            );
        }
        for (pname, slot, pty) in &param_syms {
            self.syms
                .insert(pname.clone(), Sym { kind: SymKind::Local, slot: (*slot).into(), ty: *pty });
            // A helper's parameter can be anything its callers pass (Watch class).
            self.lint.vars.insert(pname.clone(), lint::Taint::dep(lint::DEP_DYN));
        }
        // args are pushed left→right (last on top), so store params in reverse.
        for (_, slot, pty) in param_syms.iter().rev() {
            self.emit(fx_vm_op::STORE_LOCAL);
            self.emit(*slot);
            self.emit(pty.width());
        }
        self.expect_sym('{')?;
        let want = if is_entry {
            if name == "shade" {
                Ty::Vec3
            } else {
                Ty::Void // update() and poll()
            }
        } else {
            ret_ty
        };
        self.cur_fn_is_entry = is_entry; // (cur_fn was set at the top, before the params)
        self.block(want)?;
        if is_entry {
            if name == "poll" {
                self.emit_int_exports();
            }
            self.emit(fx_vm_op::RET);
            self.emit(want.width());
        } else {
            self.emit(fx_vm_op::RET_FN);
        }
        self.expect_sym('}')?;
        // Scope out this function's locals, but DON'T reuse the slots — disjoint
        // ranges so a callee can't clobber a caller's locals (no recursion).
        self.syms.retain(|_, s| !matches!(s.kind, SymKind::Local));
        let syms = &self.syms;
        self.lint.vars.retain(|n, _| syms.contains_key(n));
        match name.as_str() {
            "update" => self.update_entry = entry,
            "shade" => self.shade_entry = entry,
            "poll" => self.poll_entry = entry,
            _ => {}
        }
        Ok(())
    }

    /// `void init() { ... }` (D-500): runs once, before the first update(). Its
    /// body is compiled after every other declaration, into the init block
    /// ([`Compiler::emit_init_block`]); here it is only checked and skipped.
    fn init_decl(&mut self, ret_ty: Ty) -> Result<(), Diagnostic> {
        if ret_ty != Ty::Void {
            return self.err("init() returns nothing: declare it `void init()`");
        }
        self.expect_sym('(')?;
        if *self.cur() != Tok::Sym(')') {
            return self.err("init() takes no parameters");
        }
        self.advance();
        if self.init_body.is_some() {
            return self.err("init() is defined twice");
        }
        if *self.cur() != Tok::Sym('{') {
            return self.err("expected '{'");
        }
        self.init_body = Some(self.p);
        self.skip_braced()
    }

    fn block(&mut self, ret: Ty) -> Result<(), Diagnostic> {
        while *self.cur() != Tok::Sym('}') && *self.cur() != Tok::Eof {
            self.stmt(ret)?;
        }
        Ok(())
    }

    fn stmt(&mut self, ret: Ty) -> Result<(), Diagnostic> {
        match self.cur().clone() {
            Tok::Ident(kw) if kw == "return" => {
                self.advance();
                if self.init_returns.is_some() {
                    // init(): `return;` leaves the init code (patched to its end).
                    if *self.cur() != Tok::Sym(';') {
                        return self.err("init() returns nothing");
                    }
                    self.advance();
                    self.emit(fx_vm_op::JMP);
                    let at = self.code.len();
                    self.emit_u16(0);
                    if let Some(r) = self.init_returns.as_mut() {
                        r.push(at);
                    }
                    return Ok(());
                }
                if *self.cur() == Tok::Sym(';') {
                    self.advance();
                    if self.cur_fn_is_entry {
                        if self.cur_fn == "poll" {
                            self.emit_int_exports();
                        }
                        self.emit(fx_vm_op::RET);
                        self.emit(0);
                    } else {
                        self.emit(fx_vm_op::RET_FN);
                    }
                } else {
                    let t = self.expr()?;
                    // A fixed colour (FUG-122) returns straight from shade() via
                    // the float-free RetRgbFix / RetRgb8 — no coerce to Vec3.
                    if let Ty::Color(frac) = t {
                        if !self.cur_fn_is_entry {
                            return self.err("a fixed colour can only be returned from shade()");
                        }
                        if frac == COLOR_I8 {
                            self.emit(fx_vm_op::RET_RGB8);
                        } else {
                            self.emit2(fx_vm_op::RET_RGB_FIX, frac);
                        }
                        self.expect_sym(';')?;
                        return Ok(());
                    }
                    self.coerce(t, ret)?;
                    self.expect_sym(';')?;
                    if self.cur_fn_is_entry {
                        self.emit(fx_vm_op::RET);
                        self.emit(ret.width());
                    } else {
                        self.emit(fx_vm_op::RET_FN);
                    }
                }
                Ok(())
            }
            Tok::Ident(kw) if kw == "if" => self.if_stmt(ret),
            Tok::Ident(kw) if kw == "for" => self.for_stmt(ret),
            Tok::Ident(tyname) if self.resolve_ty(&tyname).is_some() => {
                // local decl: `float d = expr;`, `Agent a;`, `Agent tmp[8];`
                self.advance();
                let base_ty = self.resolve_ty(&tyname).unwrap();
                let name = self.eat_ident()?;
                self.local_decl(base_ty, name)
            }
            Tok::Ident(name) => {
                self.advance();
                // A call-statement (e.g. `paint(tex, uv, c);`) — only void
                // results may be discarded; a value result must be assigned.
                if *self.cur() == Tok::Sym('(') {
                    let ty = self.call(&name)?;
                    self.expect_sym(';')?;
                    if ty != Ty::Void {
                        return self.err(format!("result of {name}() is unused — assign it"));
                    }
                    return Ok(());
                }
                self.assign_stmt(name)
            }
            _ => self.err("expected statement"),
        }
    }

    /// A local variable declaration, `base_ty` + `name` already consumed. Handles
    /// scalar/vec `= expr` initializers, zero-initialized `struct`/array locals,
    /// and array suffixes. The VM no longer blanket-clears the locals scratch
    /// (FUG-122 framing hill-climb), so composite decls emit an explicit
    /// `FillLocal` to zero their slots; scalar/vec decls are initialized by `=`.
    fn local_decl(&mut self, base_ty: Ty, name: String) -> Result<(), Diagnostic> {
        // Array: `T name[N];`
        if *self.cur() == Tok::Sym('[') {
            let ty = self.maybe_array_suffix(base_ty)?;
            self.expect_sym(';')?;
            let w = self.ty_width(ty);
            let slot = self.alloc_local(w)?;
            self.fill_local(slot, w);
            self.lint.vars.insert(name.clone(), lint::Taint::default());
            self.note_sym("local", &name, slot.into(), w);
            self.syms.insert(name, Sym { kind: SymKind::Local, slot: slot.into(), ty });
            return Ok(());
        }
        // Struct (or matrix) with no initializer: `Agent a;` / `mat4 m;` (zeros).
        if matches!(base_ty, Ty::Struct(_) | Ty::Mat3 | Ty::Mat4) && *self.cur() == Tok::Sym(';') {
            self.advance();
            let w = self.ty_width(base_ty);
            let slot = self.alloc_local(w)?;
            self.fill_local(slot, w);
            self.lint.vars.insert(name.clone(), lint::Taint::default());
            self.note_sym("local", &name, slot.into(), w);
            self.syms.insert(name, Sym { kind: SymKind::Local, slot: slot.into(), ty: base_ty });
            return Ok(());
        }
        // Initialized: `T name = expr;`
        self.expect_sym('=')?;
        let et = self.expr()?;
        let taint = std::mem::take(&mut self.lint.taint);
        self.lint.vars.insert(name.clone(), taint);
        self.coerce(et, base_ty)?;
        self.expect_sym(';')?;
        let w = self.ty_width(base_ty);
        let slot = self.alloc_local(w)?;
        self.note_sym("local", &name, slot.into(), w);
        self.syms.insert(name, Sym { kind: SymKind::Local, slot: slot.into(), ty: base_ty });
        self.emit(fx_vm_op::STORE_LOCAL);
        self.emit(slot);
        self.emit(w);
        Ok(())
    }

    /// An assignment, the target `name` already consumed. Simple whole-variable
    /// assignment (`x = expr;`, including whole-struct/array copy) or an indexed /
    /// struct-field place (`agents[i].pos = expr;`).
    fn assign_stmt(&mut self, name: String) -> Result<(), Diagnostic> {
        let sym = *self.syms.get(&name).ok_or_else(|| self.mkdiag("unknown identifier"))?;
        // Buffer element store: `buf[i] = v;` -> LoadBuf/StoreBuf, not a slot place.
        if matches!(sym.kind, SymKind::Buffer) {
            return self.buffer_index_store(sym);
        }
        // Indexed / struct-field target -> place store (may emit a dynamic index
        // BEFORE the RHS, which the *_IDX store then finds beneath the value).
        if *self.cur() == Tok::Sym('[')
            || (matches!(sym.ty, Ty::Struct(_)) && *self.cur() == Tok::Sym('.'))
        {
            let place = self.parse_access(sym)?;
            if *self.cur() == Tok::Sym('.') {
                return self.err("cannot assign to a vector component");
            }
            self.expect_sym('=')?;
            let et = self.expr()?;
            // One element/field of a composite: the variable now ALSO depends on it.
            let mut taint = std::mem::take(&mut self.lint.taint);
            if matches!(sym.kind, SymKind::Local) {
                taint.dep |= lint::DEP_DYN;
            }
            let prev = self.lint.vars.remove(&name).unwrap_or_default();
            self.lint.vars.insert(name.clone(), prev.union(taint));
            self.coerce(et, place.ty)?;
            self.expect_sym(';')?;
            return self.emit_store_place(&place);
        }
        // Whole-variable assignment.
        self.expect_sym('=')?;
        let et = self.expr()?;
        let mut taint = std::mem::take(&mut self.lint.taint);
        if matches!(sym.kind, SymKind::Local) {
            // A re-assigned local is no longer one definition (Watch class).
            taint.dep |= lint::DEP_DYN;
        }
        self.lint.vars.insert(name.clone(), taint);
        self.coerce(et, sym.ty)?;
        self.expect_sym(';')?;
        let opc = match sym.kind {
            SymKind::State => fx_vm_op::STORE_STATE,
            SymKind::Local => fx_vm_op::STORE_LOCAL,
            SymKind::Uniform => return self.err("cannot assign to a uniform"),
            SymKind::Buffer => return self.err("cannot assign to a buffer; use buf[i] = ..."),
        };
        let w = self.ty_width(sym.ty);
        self.emit_slot_op(opc, sym.slot, w);
        Ok(())
    }

    /// `buf[i]` read: emit the (int) index, then LoadBuf(id); the result is one
    /// element (the buffer's elem type) on the stack.
    fn buffer_index_load(&mut self, sym: Sym) -> Result<Ty, Diagnostic> {
        self.expect_sym('[')?;
        let it = self.expr()?;
        if !it.is_scalar() {
            return self.err("buffer index must be a scalar");
        }
        self.coerce(it, Ty::Int)?;
        self.expect_sym(']')?;
        self.emit(fx_vm_op::LOAD_BUF);
        self.emit(sym.slot as u8); // buffer id
        Ok(sym.ty)
    }

    /// `buf[i] = v;` write: index first, then the value slots, then StoreBuf(id)
    /// — matching the VM's expectation of `[index, v0..v_elem]` beneath the op.
    fn buffer_index_store(&mut self, sym: Sym) -> Result<(), Diagnostic> {
        self.expect_sym('[')?;
        let it = self.expr()?;
        if !it.is_scalar() {
            return self.err("buffer index must be a scalar");
        }
        self.coerce(it, Ty::Int)?;
        self.expect_sym(']')?;
        self.expect_sym('=')?;
        let et = self.expr()?;
        self.coerce(et, sym.ty)?;
        self.expect_sym(';')?;
        self.emit(fx_vm_op::STORE_BUF);
        self.emit(sym.slot as u8); // buffer id
        Ok(())
    }

    fn if_stmt(&mut self, ret: Ty) -> Result<(), Diagnostic> {
        self.advance(); // if
        self.expect_sym('(')?;
        let ct = self.expr()?;
        if ct != Ty::Bool {
            return self.err("if condition must be bool");
        }
        self.expect_sym(')')?;
        self.emit(fx_vm_op::BR_FALSE);
        let patch_else = self.code.len();
        self.emit_u16(0); // placeholder rel
        self.expect_sym('{')?;
        self.block(ret)?;
        self.expect_sym('}')?;
        let has_else = matches!(self.cur().clone(), Tok::Ident(k) if k == "else");
        if has_else {
            self.emit(fx_vm_op::JMP);
            let patch_end = self.code.len();
            self.emit_u16(0);
            // patch else target = here
            let rel = (self.code.len() as isize - (patch_else + 2) as isize) as i16;
            self.code[patch_else..patch_else + 2].copy_from_slice(&rel.to_le_bytes());
            self.advance(); // else
            if matches!(self.cur().clone(), Tok::Ident(k) if k == "if") {
                // `else if (...) { ... }`: the chained if is the else branch, the same
                // bytecode as `else { if (...) { ... } }`.
                self.if_stmt(ret)?;
            } else {
                self.expect_sym('{')?;
                self.block(ret)?;
                self.expect_sym('}')?;
            }
            let rel_end = (self.code.len() as isize - (patch_end + 2) as isize) as i16;
            self.code[patch_end..patch_end + 2].copy_from_slice(&rel_end.to_le_bytes());
        } else {
            let rel = (self.code.len() as isize - (patch_else + 2) as isize) as i16;
            self.code[patch_else..patch_else + 2].copy_from_slice(&rel.to_le_bytes());
        }
        Ok(())
    }

    // for (init; cond; update) { body }. The instruction budget in the VM is
    // the hard bound on total iterations (no unbounded frame time).
    fn for_stmt(&mut self, ret: Ty) -> Result<(), Diagnostic> {
        use fx_vm_op::*;
        self.advance(); // 'for'
        self.expect_sym('(')?;
        self.stmt(ret)?; // init (declares loop-local, consumes ';')
        let loop_top = self.code.len();
        let ct = self.expr()?;
        if ct != Ty::Bool {
            return self.err("for condition must be bool");
        }
        self.expect_sym(';')?;
        self.emit(BR_FALSE);
        let patch_end = self.code.len();
        self.emit_u16(0);
        // The update runs AFTER the body but is written before it — skip its
        // tokens now, emit the body, then rewind and emit the update.
        let update_start = self.p;
        let mut depth = 0i32;
        while !(depth == 0 && *self.cur() == Tok::Sym(')')) && *self.cur() != Tok::Eof {
            match self.cur() {
                Tok::Sym('(') => depth += 1,
                Tok::Sym(')') => depth -= 1,
                _ => {}
            }
            self.advance();
        }
        self.expect_sym(')')?;
        self.expect_sym('{')?;
        self.block(ret)?;
        self.expect_sym('}')?;
        let after = self.p;
        self.p = update_start;
        self.assign_no_semi()?;
        self.p = after;
        self.emit(JMP);
        let rel = (loop_top as isize - (self.code.len() + 2) as isize) as i16;
        self.emit_u16(rel as u16);
        let rel_end = (self.code.len() as isize - (patch_end + 2) as isize) as i16;
        self.code[patch_end..patch_end + 2].copy_from_slice(&rel_end.to_le_bytes());
        Ok(())
    }

    fn assign_no_semi(&mut self) -> Result<(), Diagnostic> {
        let name = self.eat_ident()?;
        let sym = *self
            .syms
            .get(&name)
            .ok_or_else(|| self.mkdiag(&format!("unknown identifier '{name}'")))?;
        self.expect_sym('=')?;
        let et = self.expr()?;
        let mut taint = std::mem::take(&mut self.lint.taint);
        if matches!(sym.kind, SymKind::Local) {
            taint.dep |= lint::DEP_DYN;
        }
        self.lint.vars.insert(name.clone(), taint);
        self.coerce(et, sym.ty)?;
        let opc = match sym.kind {
            SymKind::State => fx_vm_op::STORE_STATE,
            SymKind::Local => fx_vm_op::STORE_LOCAL,
            SymKind::Uniform => return self.err("cannot assign to a uniform"),
            SymKind::Buffer => return self.err("cannot assign a buffer in a for-update"),
        };
        let w = self.ty_width(sym.ty);
        self.emit_slot_op(opc, sym.slot, w);
        Ok(())
    }

    // -- array/struct access paths --------------------------------------------

    /// Resolve an access path starting at `sym`, consuming `[index]` and `.field`
    /// postfixes while the current type is composite. Constant indices and struct
    /// offsets fold into `off`; the first non-constant index is EMITTED here (so
    /// it lands on the stack) and recorded as the place's dynamic term. Stops when
    /// the type becomes a scalar/vec (a trailing `.xyz` is then a swizzle the
    /// caller handles). Errors on a second dynamic index (one per access).
    fn parse_access(&mut self, sym: Sym) -> Result<Place, Diagnostic> {
        let mut p = Place {
            kind: sym.kind,
            base: sym.slot,
            off: 0,
            dynamic: false,
            stride: 0,
            count: 0,
            ty: sym.ty,
            width: self.ty_width(sym.ty),
        };
        loop {
            match self.cur().clone() {
                Tok::Sym('[') => {
                    // A matrix indexes like an array of its columns (`m[c]` is a
                    // vecN), and a vector like an array of floats (`v[i]`, so
                    // `m[c][r]` is one element) — same slot layout.
                    let info = match p.ty {
                        Ty::Array(i) => self.arrays[i as usize], // Copy
                        Ty::Mat3 | Ty::Mat4 => {
                            let n = p.ty.mat_n();
                            ArrayInfo { elem: Ty::vec_of(n), elem_w: n, count: n }
                        }
                        Ty::Vec2 | Ty::Vec3 | Ty::Vec4 => {
                            ArrayInfo { elem: Ty::Float, elem_w: 1, count: p.ty.width() }
                        }
                        _ => return self.err("cannot index a non-array"),
                    };
                    self.advance(); // '['
                    if let Tok::Num(v, true) = self.cur().clone() {
                        // constant index -> fold into the static offset
                        self.advance();
                        self.expect_sym(']')?;
                        let ix = v as i64;
                        if ix < 0 || ix >= info.count as i64 {
                            return self.err("array index out of range");
                        }
                        let add = (ix as u8).wrapping_mul(info.elem_w);
                        p.off = p
                            .off
                            .checked_add(add)
                            .ok_or_else(|| self.mkdiag("access offset overflow"))?;
                    } else {
                        // dynamic index -> emit it (coerced to int), record stride
                        if p.dynamic {
                            return self.err("only one dynamic index per access");
                        }
                        let it = self.expr()?;
                        if !it.is_scalar() {
                            return self.err("array index must be a scalar");
                        }
                        self.coerce(it, Ty::Int)?;
                        self.expect_sym(']')?;
                        p.dynamic = true;
                        p.stride = info.elem_w;
                        p.count = info.count;
                    }
                    p.ty = info.elem;
                    p.width = info.elem_w;
                }
                Tok::Sym('.') => {
                    let si = match p.ty {
                        Ty::Struct(i) => i,
                        _ => break, // scalar/vec: a trailing swizzle for the caller
                    };
                    self.advance(); // '.'
                    let field = self.eat_ident()?;
                    let found = self.structs[si as usize]
                        .fields
                        .iter()
                        .find(|f| f.name == field)
                        .map(|f| (f.ty, f.offset));
                    let (fty, foff) = match found {
                        Some(x) => x,
                        None => return self.err(format!("no field .{field}")),
                    };
                    p.off = p
                        .off
                        .checked_add(foff)
                        .ok_or_else(|| self.mkdiag("access offset overflow"))?;
                    p.ty = fty;
                    p.width = self.ty_width(fty);
                }
                _ => break,
            }
        }
        Ok(p)
    }

    /// Emit a load of `p`'s slots onto the stack (the dynamic index, if any, is
    /// already on the stack from [`parse_access`]).
    fn emit_load_place(&mut self, p: &Place) -> Result<(), Diagnostic> {
        use fx_vm_op::*;
        if p.dynamic {
            let opc = match p.kind {
                SymKind::State => LOAD_STATE_IDX,
                SymKind::Local => LOAD_LOCAL_IDX,
                SymKind::Uniform => {
                    return self.err("a uniform can only be indexed by a constant; copy it to a local first")
                }
                SymKind::Buffer => return self.err("internal: buffers use LoadBuf, not a place"),
            };
            self.emit_idx_op(opc, p);
        } else {
            let opc = match p.kind {
                SymKind::Uniform => LOAD_UNIFORM,
                SymKind::State => LOAD_STATE,
                SymKind::Local => LOAD_LOCAL,
                SymKind::Buffer => return self.err("internal: buffers use LoadBuf, not a place"),
            };
            let slot = p
                .base
                .checked_add(p.off as u16)
                .ok_or_else(|| self.mkdiag("access offset overflow"))?;
            self.emit_slot_op(opc, slot, p.width);
        }
        Ok(())
    }

    /// Emit a store into `p`. For a dynamic place the value's `width` slots are on
    /// top of the stack with the index just beneath them (the *_IDX store pops the
    /// values then the index).
    fn emit_store_place(&mut self, p: &Place) -> Result<(), Diagnostic> {
        use fx_vm_op::*;
        if matches!(p.kind, SymKind::Uniform) {
            return self.err("cannot assign to a uniform");
        }
        if p.dynamic {
            let opc = if matches!(p.kind, SymKind::State) {
                STORE_STATE_IDX
            } else {
                STORE_LOCAL_IDX
            };
            self.emit_idx_op(opc, p);
        } else {
            let opc = if matches!(p.kind, SymKind::State) {
                STORE_STATE
            } else {
                STORE_LOCAL
            };
            let slot = p
                .base
                .checked_add(p.off as u16)
                .ok_or_else(|| self.mkdiag("access offset overflow"))?;
            self.emit_slot_op(opc, slot, p.width);
        }
        Ok(())
    }

    // -- expressions (Pratt-ish precedence climbing) --------------------------

    fn expr(&mut self) -> Result<Ty, Diagnostic> {
        let t = self.expr_bp(0)?;
        if *self.cur() == Tok::Sym('?') {
            return self.ternary(t);
        }
        Ok(t)
    }

    /// `cond ? a : b`, after `cond`: the lowest precedence, right-associative (`c1 ? a :
    /// c2 ? b : c`). Real branches, so only the chosen arm runs (a driver's `c ? uart_tx(x)
    /// : 0` sends nothing when c is false):
    ///   <cond> BR_FALSE L1 ; <a> JMP L2 ; L1: <b> (coerced to a's type) ; L2:
    /// Values the enclosing expression pushed before it stay on the stack across both arms;
    /// the optimizer, memo pass and JIT never span a branch target, so that is safe. The
    /// emit-time peepholes that look back at the last bytes written (constant casts, the
    /// LoadCtxFix rewrite, swizzle provenance) must not see one arm as the whole value, so
    /// their state is cleared after each arm.
    fn ternary(&mut self, cond: Ty) -> Result<Ty, Diagnostic> {
        if cond != Ty::Bool {
            return self.err("the condition before '?' must be bool (a comparison, && or ||)");
        }
        let ct = std::mem::take(&mut self.lint.taint);
        self.advance(); // '?'
        self.emit(fx_vm_op::BR_FALSE);
        let patch_else = self.code.len();
        self.emit_u16(0);
        let tt = self.expr()?;
        let at = std::mem::take(&mut self.lint.taint);
        self.emit(fx_vm_op::JMP);
        let patch_end = self.code.len();
        self.emit_u16(0);
        self.last_const = None;
        self.ctx_prov = None;
        let rel = (self.code.len() as isize - (patch_else + 2) as isize) as i16;
        self.code[patch_else..patch_else + 2].copy_from_slice(&rel.to_le_bytes());
        if *self.cur() != Tok::Sym(':') {
            return self.err("expected ':' in `cond ? a : b`");
        }
        self.advance(); // ':'
        let et = self.expr()?;
        if et != tt {
            // The else arm takes the then arm's type (int -> float and the like); anything
            // coerce refuses is an error, so both arms always leave the same slots.
            self.coerce(et, tt).map_err(|_| {
                self.mkdiag(&format!(
                    "the two arms of `? :` must have the same type (here {} and {})",
                    ty_name(tt),
                    ty_name(et)
                ))
            })?;
        }
        let rel_end = (self.code.len() as isize - (patch_end + 2) as isize) as i16;
        self.code[patch_end..patch_end + 2].copy_from_slice(&rel_end.to_le_bytes());
        self.last_const = None;
        self.ctx_prov = None;
        let bt = std::mem::take(&mut self.lint.taint);
        self.lint.taint = ct.union(at).union(bt);
        Ok(tt)
    }

    fn expr_bp(&mut self, min_bp: u8) -> Result<Ty, Diagnostic> {
        let p0 = self.p;
        let l_start = self.code.len();
        let mut lty = self.unary()?;
        let mut lt = std::mem::take(&mut self.lint.taint);
        let mut l_lit = self.float_lit_since(l_start);
        loop {
            let (op, bp): (&str, u8) = match self.cur().clone() {
                Tok::Sym2(['&', '&']) => ("&&", 1),
                Tok::Sym2(['|', '|']) => ("||", 1),
                Tok::Sym2(['=', '=']) => ("==", 2),
                Tok::Sym2(['!', '=']) => ("!=", 2),
                Tok::Sym('<') => ("<", 2),
                Tok::Sym('>') => (">", 2),
                Tok::Sym2(['<', '=']) => ("<=", 2),
                Tok::Sym2(['>', '=']) => (">=", 2),
                Tok::Sym('+') => ("+", 3),
                Tok::Sym('-') => ("-", 3),
                Tok::Sym('*') => ("*", 4),
                Tok::Sym('/') => ("/", 4),
                Tok::Sym('%') => ("%", 4),
                _ => break,
            };
            if bp < min_bp {
                break;
            }
            let (_, op_line, op_col) = self.lx_toks[self.p];
            self.advance();
            let r_start = self.code.len();
            let rty = self.expr_bp(bp + 1)?;
            let rt = std::mem::take(&mut self.lint.taint);
            lt = self.lint.binop(op, lt, rt, op_line, op_col);
            let r_lit = self.float_lit_since(r_start);
            self.warn_fixed_float_literal(op, &[(lty, l_lit), (rty, r_lit)], op_line, op_col);
            lty = if lty.is_mat() || rty.is_mat() {
                self.emit_mat_binop(op, lty, rty, l_start, r_start)?
            } else {
                self.emit_binop(op, lty, rty)?
            };
            l_lit = None;
            self.watch_point(p0, lty, lt.dep);
        }
        self.lint.taint = lt;
        Ok(lty)
    }

    /// The value of the float literal compiled since code offset `start`, if
    /// that is all that was compiled (`0.6`, `-0.6`, `(0.6)`).
    fn float_lit_since(&self, start: usize) -> Option<f32> {
        let k = self.last_const?;
        if k.is_int || k.pos != start {
            return None;
        }
        let v = f32::from_bits(k.bits);
        let n = self.code.len() - start;
        if n == 3 {
            Some(v)
        } else if n == 5 && self.code[start + 3] == fx_vm_op::NEG && self.code[start + 4] == 1 {
            Some(-v)
        } else {
            None
        }
    }

    /// Per-LED code only: shade() and the helper functions (update()/poll()
    /// run once per frame, where a conversion is noise).
    fn in_per_led_code(&self) -> bool {
        !matches!(self.cur_fn.as_str(), "update" | "poll" | "init")
    }

    fn warn_at(&mut self, line: u32, col: u32, msg: String) {
        if self.perf_warnings.len() < 32 && !self.perf_warnings.iter().any(|w| w.line == line && w.msg == msg) {
            self.perf_warnings.push(Diagnostic { line, col, msg });
        }
    }

    /// Warn when a scalar fixed-point operand meets a float LITERAL: scalar
    /// promotion makes the whole operation soft-float (a fixed→float convert,
    /// the float op, and usually a float→fixed convert back) when the author
    /// meant `x * fixed(0.6)`. The study behind this (docs/design/
    /// fx-perf-study.md, Q2) found it in 8 of 30 in-app agent programs.
    fn warn_fixed_float_literal(&mut self, what: &str, args: &[(Ty, Option<f32>)], line: u32, col: u32) {
        if !self.in_per_led_code() {
            return;
        }
        let fixed = args
            .iter()
            .find(|(t, _)| matches!(t, Ty::Fixed | Ty::Fixed8 | Ty::Fixed16))
            .map(|(t, _)| *t);
        let lit = args.iter().find_map(|(t, l)| if *t == Ty::Float { *l } else { None });
        if let (Some(ft), Some(v)) = (fixed, lit) {
            let (fname, sfx) = match ft {
                Ty::Fixed8 => ("fixed8", "fx8"),
                Ty::Fixed16 => ("fixed16", "fx16"),
                _ => ("fixed", "fx"),
            };
            let shown = fmt_lit(v);
            // The suffix form only where it is valid: fixed8/fixed16 literals hold [-2, 2).
            let fix = if ft == Ty::Fixed || v.abs() < 2.0 {
                format!("{shown}{sfx} (or {fname}({shown}))")
            } else {
                format!("{fname}({shown})")
            };
            self.warn_at(
                line,
                col,
                format!(
                    "{PERF_WARNING_PREFIX}`{what}` mixes a {fname} value with the float literal {shown}, so it runs in \
                     soft-float (~3x the cycles, with fixed<->float conversions) on every LED; write \
                     {fix} to keep it integer"
                ),
            );
        }
    }

    fn emit_binop(&mut self, op: &str, l: Ty, r: Ty) -> Result<Ty, Diagnostic> {
        use fx_vm_op::*;
        // Comparisons -> Bool (scalars). Promote to a common numeric type.
        if matches!(op, "<" | ">" | "<=" | ">=" | "==" | "!=") {
            if !l.is_scalar() || !r.is_scalar() {
                return self.err("comparison operands must be scalar");
            }
            let p = self.promote_scalars(l, r)?;
            let kind = match op {
                "<" => 0,
                "<=" => 1,
                ">" => 2,
                ">=" => 3,
                "==" => 4,
                _ => 5,
            };
            // Fixed-family scalars are scaled integers → the integer compare
            // gives the right ordering; only true float needs the float compare.
            let int_cmp = matches!(p, Ty::Int | Ty::Fixed | Ty::Fixed8 | Ty::Fixed16);
            self.emit(if int_cmp { CMP_I } else { CMP });
            self.emit(kind);
            return Ok(Ty::Bool);
        }
        if matches!(op, "&&" | "||") {
            self.emit(LOGIC);
            self.emit(if op == "&&" { 0 } else { 1 });
            return Ok(Ty::Bool);
        }
        if !l.is_num() || !r.is_num() {
            return self.err("arithmetic on non-numeric");
        }
        // Any vector operand: float-vector arithmetic with scalar broadcast.
        if l.width() > 1 || r.width() > 1 {
            return self.emit_vec_arith(op, l, r);
        }
        // Scalar arithmetic: promote to a common type, emit the typed op. Fixed-
        // family +/-/% reuse the integer ops (the representation is a scaled
        // integer); * and / are format-aware (shift by the fraction width).
        let p = self.promote_scalars(l, r)?;
        // Fraction width of the narrow fixed formats for the *FixN mul/div.
        let frac = match p {
            Ty::Fixed8 => Some(6u8),
            Ty::Fixed16 => Some(14),
            _ => None,
        };
        match (op, p) {
            ("+", Ty::Int) | ("+", Ty::Fixed) | ("+", Ty::Fixed8) | ("+", Ty::Fixed16) => {
                self.emit(ADD_I)
            }
            ("-", Ty::Int) | ("-", Ty::Fixed) | ("-", Ty::Fixed8) | ("-", Ty::Fixed16) => {
                self.emit(SUB_I)
            }
            ("*", Ty::Int) => self.emit(MUL_I),
            ("/", Ty::Int) => self.emit(DIV_I),
            // Fixed-point remainder is the plain integer remainder of the scaled ints.
            ("%", Ty::Int) | ("%", Ty::Fixed) | ("%", Ty::Fixed8) | ("%", Ty::Fixed16) => {
                self.emit(MOD_I)
            }
            ("%", Ty::Float) => return self.err("'%' is integer-only; use mod() for floats"),
            ("*", Ty::Fixed) => self.emit(MUL_FIX),
            ("/", Ty::Fixed) => self.emit(DIV_FIX),
            ("*", Ty::Fixed8) | ("*", Ty::Fixed16) => self.emit2(MUL_FIX_N, frac.unwrap()),
            ("/", Ty::Fixed8) | ("/", Ty::Fixed16) => self.emit2(DIV_FIX_N, frac.unwrap()),
            ("+", Ty::Float) => self.emit2(ADD, 1),
            ("-", Ty::Float) => self.emit2(SUB, 1),
            ("*", Ty::Float) => self.emit2(MUL, 1),
            ("/", Ty::Float) => self.emit2(DIV, 1),
            _ => return self.err("bad operator"),
        }
        Ok(p)
    }

    fn emit2(&mut self, a: u8, b: u8) {
        self.emit(a);
        self.emit(b);
    }

    /// Promote the two scalar operands already on the stack (left below, right
    /// on top) to a common type, emitting conversions. Widest wins along the
    /// lattice Int < Fixed8 < Fixed16 < Fixed < Float (more range/precision).
    fn promote_scalars(&mut self, l: Ty, r: Ty) -> Result<Ty, Diagnostic> {
        let asnum = |t: Ty| if t == Ty::Bool { Ty::Int } else { t };
        let (l, r) = (asnum(l), asnum(r));
        let rank = |t: Ty| match t {
            Ty::Int => 0,
            Ty::Fixed8 => 1,
            Ty::Fixed16 => 2,
            Ty::Fixed => 3,
            _ => 4, // Float
        };
        let p = if rank(l) >= rank(r) { l } else { r };
        if r != p {
            self.coerce(r, p)?; // top
        }
        if l != p {
            // bring left to top, convert, restore order
            self.emit2(fx_vm_op::SWAP, 1);
            self.emit(1);
            self.coerce(l, p)?;
            self.emit2(fx_vm_op::SWAP, 1);
            self.emit(1);
        }
        Ok(p)
    }

    /// Float-vector arithmetic with scalar broadcast (handles vec⊙vec,
    /// vec⊙scalar, scalar⊙vec — for +,-,*,/). Vectors are float in v1.
    fn emit_vec_arith(&mut self, op: &str, l: Ty, r: Ty) -> Result<Ty, Diagnostic> {
        use fx_vm_op::*;
        let opc = match op {
            "+" => ADD,
            "-" => SUB,
            "*" => MUL,
            "/" => DIV,
            _ => return self.err("bad vector operator"),
        };
        let lw = l.width();
        let rw = r.width();
        if lw > 1 && rw > 1 {
            if lw != rw {
                return self.err("mismatched vector widths");
            }
            self.emit2(opc, lw);
            return Ok(Ty::vec_of(lw));
        }
        if lw > 1 && rw == 1 {
            // vec ⊙ scalar : coerce scalar→float (top), broadcast, op
            if r != Ty::Float {
                self.coerce(r, Ty::Float)?;
            }
            self.broadcast_top(lw);
            self.emit2(opc, lw);
            return Ok(Ty::vec_of(lw));
        }
        // scalar ⊙ vec : [s, v]. Reorder to keep operand order for -,/.
        // 1) Swap(1, rw) -> [v, s]  2) coerce s->float, broadcast -> [v, s(rw)]
        // 3) Swap(rw, rw) -> [s(rw), v]  4) op
        self.emit2(SWAP, 1);
        self.emit(rw);
        if l != Ty::Float {
            self.coerce(l, Ty::Float)?;
        }
        self.broadcast_top(rw);
        self.emit2(SWAP, rw);
        self.emit(rw);
        self.emit2(opc, rw);
        Ok(Ty::vec_of(rw))
    }

    // -- matrices (lowered to vecN ops; no matrix opcode exists) ---------------
    //
    // A mat3/mat4 value is 9/16 contiguous float slots, column-major. Every
    // operation parks its operands in slots (a plain uniform/local operand is
    // read in place; anything else goes to the function's scratch locals) and
    // rebuilds the result column by column with Load + Swizzle-broadcast + Mul
    // + Add (the optimizer fuses broadcast+Mul into Scale), Dot, Neg, Div. So a
    // matrix program is ordinary bytecode for any shipped VM / JIT / cost model.

    /// Scratch locals for one lowering sequence (`need` slots), reused per function.
    fn mat_scratch(&mut self, need: u8) -> Result<u8, Diagnostic> {
        if let Some((slot, w)) = self.mat_scratch {
            if w >= need {
                return Ok(slot);
            }
        }
        let slot = self.alloc_local(need)?;
        self.mat_scratch = Some((slot, need));
        Ok(slot)
    }

    /// If `code[start..end]` is exactly one whole-variable load of width `w`
    /// (LoadUniform/LoadState/LoadLocal), its (opcode, slot).
    fn lone_load(&self, start: usize, end: usize, w: u8) -> Option<(u8, u8)> {
        use fx_vm_op::*;
        if end != start + 3 || end > self.code.len() {
            return None;
        }
        let (op, slot, lw) = (self.code[start], self.code[start + 1], self.code[start + 2]);
        (matches!(op, LOAD_UNIFORM | LOAD_STATE | LOAD_LOCAL) && lw == w).then_some((op, slot))
    }

    /// Load `w` slots at offset `off` of an operand source.
    fn load_src(&mut self, src: (u8, u8), off: u8, w: u8) {
        self.emit(src.0);
        self.emit(src.1 + off);
        self.emit(w);
    }

    /// Move a binary operator's two operands (left = `code[ls..rs]`, right =
    /// `code[rs..]`, both already emitted) into slots and return their sources.
    /// Scalars are converted to float first. A right operand that is a lone
    /// load is read in place; so is a lone left uniform/local (a state variable
    /// could be rewritten by a call in the right operand, so it is copied).
    fn mat_operands(&mut self, l: Ty, r: Ty, ls: usize, rs: usize) -> Result<((u8, u8), (u8, u8)), Diagnostic> {
        use fx_vm_op::*;
        let (lw, rw) = (l.width(), r.width());
        if r.is_scalar() && r != Ty::Float {
            self.coerce(r, Ty::Float)?;
        }
        let r_direct = self.lone_load(rs, self.code.len(), rw);
        let l_direct = if l.is_scalar() && l != Ty::Float {
            None
        } else {
            self.lone_load(ls, rs, lw).filter(|(op, _)| *op != LOAD_STATE)
        };
        let need = if r_direct.is_none() { rw } else { 0 } + if l_direct.is_none() { lw } else { 0 };
        let t = if need > 0 { self.mat_scratch(need)? } else { 0 };
        let rsrc = match r_direct {
            Some(src) => {
                self.code.truncate(rs);
                src
            }
            None => {
                self.emit(STORE_LOCAL);
                self.emit(t);
                self.emit(rw);
                (LOAD_LOCAL, t)
            }
        };
        let roff = if r_direct.is_none() { rw } else { 0 };
        let lsrc = match l_direct {
            Some(src) => {
                self.code.drain(ls..ls + 3);
                src
            }
            None => {
                if l.is_scalar() && l != Ty::Float {
                    self.coerce(l, Ty::Float)?;
                }
                self.emit(STORE_LOCAL);
                self.emit(t + roff);
                self.emit(lw);
                (LOAD_LOCAL, t + roff)
            }
        };
        self.ctx_prov = None;
        self.last_const = None;
        Ok((lsrc, rsrc))
    }

    /// Park the single matrix/vector value emitted since `start` (on top of the
    /// stack) in slots: in place if it is a lone load, else in scratch.
    fn mat_operand1(&mut self, ty: Ty, start: usize) -> Result<(u8, u8), Diagnostic> {
        use fx_vm_op::*;
        let w = ty.width();
        if let Some(src) = self.lone_load(start, self.code.len(), w) {
            self.code.truncate(start);
            self.ctx_prov = None;
            self.last_const = None;
            return Ok(src);
        }
        let t = self.mat_scratch(w)?;
        self.emit(STORE_LOCAL);
        self.emit(t);
        self.emit(w);
        Ok((LOAD_LOCAL, t))
    }

    /// `a * x` for a matrix `a` (source, n×n) and an n-vector x whose component
    /// k is at `(x, off + k)`: sum_k col_k(a) * x[k]  (n Mul + (n-1) Add, vecN).
    fn mat_times_cols(&mut self, a: (u8, u8), n: u8, x: (u8, u8), off: u8) {
        use fx_vm_op::*;
        for k in 0..n {
            self.load_src(a, k * n, n);
            self.load_src(x, off + k, 1);
            self.broadcast_top(n);
            self.emit2(MUL, n);
            if k > 0 {
                self.emit2(ADD, n);
            }
        }
    }

    fn emit_mat_binop(&mut self, op: &str, l: Ty, r: Ty, ls: usize, rs: usize) -> Result<Ty, Diagnostic> {
        use fx_vm_op::*;
        let (ln, rn) = (l.mat_n(), r.mat_n());
        let shape = |t: Ty| ty_name(t);
        // Validate the shape before touching the code.
        enum K {
            MatVec(u8),
            VecMat(u8),
            MatMat(u8),
            AddSub(u8, u8),
            MatScalar(u8, u8),
            ScalarMat(u8),
        }
        let k = match (ln, rn) {
            (n, m) if n > 0 && m > 0 => {
                if n != m {
                    return self.err(format!("{} {op} {}: matrix sizes differ", shape(l), shape(r)));
                }
                match op {
                    "*" => K::MatMat(n),
                    "+" => K::AddSub(n, ADD),
                    "-" => K::AddSub(n, SUB),
                    _ => return self.err(format!("matrix operator '{op}' is not supported (use * + -)")),
                }
            }
            (n, 0) if r.is_vec() => {
                if op != "*" {
                    return self.err(format!("{} {op} {}: only * applies a matrix to a vector", shape(l), shape(r)));
                }
                if r.width() != n {
                    let hint = if n == 4 && r == Ty::Vec3 {
                        "; use transform(m, p) for a point or (m * vec4(d, 0.0)).xyz for a direction"
                    } else {
                        ""
                    };
                    return self.err(format!("{} * {}: dimension mismatch{hint}", shape(l), shape(r)));
                }
                K::MatVec(n)
            }
            (0, n) if l.is_vec() => {
                if op != "*" || l.width() != n {
                    return self.err(format!("{} {op} {}: only vec{n} * mat{n} is defined", shape(l), shape(r)));
                }
                K::VecMat(n)
            }
            (n, 0) if r.is_scalar() => match op {
                "*" => K::MatScalar(n, MUL),
                "/" => K::MatScalar(n, DIV),
                _ => return self.err(format!("{} {op} scalar: only * and / scale a matrix", shape(l))),
            },
            (0, n) if l.is_scalar() => {
                if op != "*" {
                    return self.err(format!("scalar {op} {}: only * scales a matrix", shape(r)));
                }
                K::ScalarMat(n)
            }
            _ => return self.err(format!("{} {op} {}: unsupported operand types", shape(l), shape(r))),
        };
        let (a, b) = self.mat_operands(l, r, ls, rs)?;
        Ok(match k {
            K::MatVec(n) => {
                self.mat_times_cols(a, n, b, 0);
                Ty::vec_of(n)
            }
            K::VecMat(n) => {
                for c in 0..n {
                    self.load_src(a, 0, n);
                    self.load_src(b, c * n, n);
                    self.emit2(DOT, n);
                }
                Ty::vec_of(n)
            }
            K::MatMat(n) => {
                for j in 0..n {
                    self.mat_times_cols(a, n, b, j * n);
                }
                Ty::mat_of(n)
            }
            K::AddSub(n, opc) => {
                for c in 0..n {
                    self.load_src(a, c * n, n);
                    self.load_src(b, c * n, n);
                    self.emit2(opc, n);
                }
                Ty::mat_of(n)
            }
            K::MatScalar(n, opc) => {
                for c in 0..n {
                    self.load_src(a, c * n, n);
                    self.load_src(b, 0, 1);
                    self.broadcast_top(n);
                    self.emit2(opc, n);
                }
                Ty::mat_of(n)
            }
            K::ScalarMat(n) => {
                for c in 0..n {
                    self.load_src(b, c * n, n);
                    self.load_src(a, 0, 1);
                    self.broadcast_top(n);
                    self.emit2(MUL, n);
                }
                Ty::mat_of(n)
            }
        })
    }

    /// `-m`: column-wise Neg.
    fn emit_mat_neg(&mut self, t: Ty, start: usize) -> Result<Ty, Diagnostic> {
        let n = t.mat_n();
        let a = self.mat_operand1(t, start)?;
        for c in 0..n {
            self.load_src(a, c * n, n);
            self.emit2(fx_vm_op::NEG, n);
        }
        Ok(t)
    }

    /// `matN(...)` (the `(` consumed): one scalar = that diagonal (`mat4(1.0)` is
    /// the identity); one matrix = a copy, or mat3(mat4) = its upper-left 3×3,
    /// mat4(mat3) = it with an identity 4th row/column (GLSL); otherwise N column
    /// vectors / N×N scalars / any mix totalling N×N components, column-major.
    fn mat_ctor(&mut self, cty: Ty) -> Result<Ty, Diagnostic> {
        let n = cty.mat_n();
        let w = cty.width();
        let mut args: Vec<(Ty, usize)> = Vec::new();
        let mut taint = lint::Taint::default();
        loop {
            let start = self.code.len();
            let at = self.expr()?;
            taint = taint.union(std::mem::take(&mut self.lint.taint));
            if at.is_scalar() && at != Ty::Float {
                self.coerce(at, Ty::Float)?;
            } else if !(at.is_scalar() || at.is_vec() || at.is_mat()) {
                return self.err(format!("{}() takes scalars, vectors or a matrix", ty_name(cty)));
            }
            args.push((if at.is_scalar() { Ty::Float } else { at }, start));
            if *self.cur() == Tok::Sym(',') {
                self.advance();
            } else {
                break;
            }
        }
        self.expect_sym(')')?;
        self.lint.taint = taint;
        if args.len() == 1 {
            let (at, start) = args[0];
            if at == Ty::Float {
                let s = self.mat_operand1(Ty::Float, start)?;
                for c in 0..n {
                    for r in 0..n {
                        if r == c {
                            self.load_src(s, 0, 1);
                        } else {
                            self.push_const(0.0f32.to_bits());
                        }
                    }
                }
                return Ok(cty);
            }
            if at.is_mat() {
                let m = at.mat_n();
                if m == n {
                    return Ok(cty);
                }
                let a = self.mat_operand1(at, start)?;
                if n == 3 {
                    for c in 0..3 {
                        self.load_src(a, c * 4, 3);
                    }
                } else {
                    for c in 0..3 {
                        self.load_src(a, c * 3, 3);
                        self.push_const(0.0f32.to_bits());
                    }
                    for v in [0.0f32, 0.0, 0.0, 1.0] {
                        self.push_const(v.to_bits());
                    }
                }
                return Ok(cty);
            }
        }
        if args.iter().any(|(t, _)| t.is_mat()) {
            return self.err(format!("{}(m) takes the matrix alone", ty_name(cty)));
        }
        let got: u32 = args.iter().map(|(t, _)| t.width() as u32).sum();
        if got != w as u32 {
            return self.err(format!(
                "{}() needs 1 scalar (diagonal), {n} column vec{n}s or {w} scalars (column-major), got {got} components",
                ty_name(cty)
            ));
        }
        Ok(cty)
    }

    /// transpose(m) and transform(m, p) — args already on the stack.
    fn emit_mat_builtin(&mut self, name: &str, args: &[Ty]) -> Result<Ty, Diagnostic> {
        use fx_vm_op::*;
        if name == "transpose" {
            let [m] = args else { return self.err("transpose(m) takes one matrix") };
            if !m.is_mat() {
                return self.err("transpose(m) takes a mat3 or mat4");
            }
            let n = m.mat_n();
            let t = self.mat_scratch(m.width())?;
            self.emit(STORE_LOCAL);
            self.emit(t);
            self.emit(m.width());
            for c in 0..n {
                for r in 0..n {
                    self.load_src((LOAD_LOCAL, t), r * n + c, 1);
                }
            }
            return Ok(*m);
        }
        // transform(mat4 m, vec3 p) = (m * vec4(p, 1.0)).xyz, the affine point
        // transform (rotation/scale + translation), without the 4th row:
        // 9 Mul + 9 Add instead of 16 + 12. transform(mat3, vec2) likewise in 2D.
        let ok = matches!(args, [Ty::Mat4, Ty::Vec3] | [Ty::Mat3, Ty::Vec2]);
        if !ok {
            return self.err("transform(m, p) takes (mat4, vec3) or (mat3, vec2)");
        }
        let (n, pw) = (args[0].mat_n(), args[1].width());
        let t = self.mat_scratch(pw + n * n)?;
        self.emit(STORE_LOCAL);
        self.emit(t);
        self.emit(pw);
        self.emit(STORE_LOCAL);
        self.emit(t + pw);
        self.emit(n * n);
        let (p, m) = ((LOAD_LOCAL, t), (LOAD_LOCAL, t + pw));
        for k in 0..pw {
            self.load_src(m, k * n, pw);
            self.load_src(p, k, 1);
            self.broadcast_top(pw);
            self.emit2(MUL, pw);
            if k > 0 {
                self.emit2(ADD, pw);
            }
        }
        self.load_src(m, pw * n, pw);
        self.emit2(ADD, pw);
        Ok(Ty::vec_of(pw))
    }

    /// Broadcast the scalar on top of the stack to a width-`n` vector (.xxx).
    fn broadcast_top(&mut self, n: u8) {
        self.emit(fx_vm_op::SWIZZLE);
        self.emit(1);
        self.emit(n);
        for _ in 0..n {
            self.emit(0);
        }
    }

    /// A sub-expression spanning tokens `p0..self.p` was just compiled (its
    /// value, of type `ty`, is on top of the stack). In a watch build, if that
    /// span is watched, copy the value into the watch's hidden storage.
    fn watch_point(&mut self, p0: usize, ty: Ty, dep: u8) {
        let Some(mut w) = self.watch.take() else { return };
        if let Some(&k) = w.spans.get(&(p0, self.p)) {
            if w.last != Some((p0, self.p, self.code.len())) {
                w.seen[k] = true;
                if let Err(e) = self.watch_emit(&mut w, k, ty, dep) {
                    w.infos[k].error.get_or_insert(e);
                }
                w.last = Some((p0, self.p, self.code.len()));
            }
        }
        self.watch = Some(w);
    }

    fn watch_emit(&mut self, w: &mut WatchCtx, k: usize, ty: Ty, dep: u8) -> Result<(), String> {
        use fx_vm_op::*;
        let (name, decode) = match ty {
            Ty::Float | Ty::Vec2 | Ty::Vec3 | Ty::Vec4 | Ty::Mat3 | Ty::Mat4 => (ty_name(ty), "f32".to_string()),
            Ty::Int => ("int", "i32".into()),
            Ty::Fixed => ("fixed", "q16".into()),
            Ty::Fixed16 => ("fixed16", "q14".into()),
            Ty::Fixed8 => ("fixed8", "q6".into()),
            Ty::Bool => ("bool", "bool".into()),
            Ty::Color(COLOR_I8) => ("color", "u8".into()),
            Ty::Color(f) => ("color", format!("q{f}")),
            Ty::Void => return Err("a void call has no value to watch".into()),
            Ty::Struct(_) | Ty::Array(_) => return Err("watch a field or element, not a whole struct / array".into()),
        };
        let width = ty.width();
        let per_frame = matches!(self.cur_fn.as_str(), "update" | "init" | "poll");
        let class = if per_frame {
            if dep == 0 {
                Variance::Const
            } else {
                Variance::Frame
            }
        } else {
            lint::Taint::dep(dep).variance()
        };
        let info = &mut w.infos[k];
        if info.error.is_some() {
            return Ok(());
        }
        info.ty = name.to_string();
        info.width = width;
        info.decode = decode;
        info.class = Some(match info.class {
            Some(c) => memo::join(c, class),
            None => class,
        });
        if info.func.is_empty() {
            info.func = self.cur_fn.clone();
        }
        if self.const_init || self.cur_fn.is_empty() {
            // A declaration (a state's initial value, a uniform's range).
            return Err(WATCH_NOT_PER_FRAME.into());
        }
        // The storage kind is fixed by the first emission (a helper's watch is
        // per-LED); the slots / buffer ids are assigned in `watch_alloc`.
        if info.store == WatchStore::None {
            info.store = if per_frame {
                WatchStore::State { slot: 0 }
            } else {
                WatchStore::Led { buffers: vec![0; width.div_ceil(4) as usize] }
            };
        }
        let store = info.store.clone();
        if matches!(store, WatchStore::State { .. }) != per_frame {
            // A helper called from update(): its per-LED storage has no LED there.
            return Ok(());
        }
        // Park the value in scratch locals, put it back, then store copies.
        let scratch = match &w.scratch {
            Some((f, slot, sw)) if *f == self.cur_fn && *sw >= width => *slot,
            _ => {
                let slot = self.alloc_local(width).map_err(|_| "out of local slots for watches".to_string())?;
                w.scratch = Some((self.cur_fn.clone(), slot, width));
                slot
            }
        };
        self.ctx_prov = None;
        self.last_const = None;
        self.emit(STORE_LOCAL);
        self.emit(scratch);
        self.emit(width);
        self.emit(LOAD_LOCAL);
        self.emit(scratch);
        self.emit(width);
        match store {
            WatchStore::State { .. } => {
                self.emit(LOAD_LOCAL);
                self.emit(scratch);
                self.emit(width);
                self.emit(STORE_STATE);
                w.state_patches.push((self.code.len(), k));
                self.emit(0);
                self.emit(width);
            }
            WatchStore::Led { buffers } => {
                for i in 0..buffers.len() {
                    let off = i as u8 * 4;
                    let n = (width - off).min(4);
                    self.emit(LOAD_CTX);
                    self.emit(fx_ctx::LED_IDX);
                    self.emit(F2I);
                    self.emit(LOAD_LOCAL);
                    self.emit(scratch + off);
                    self.emit(n);
                    self.emit(STORE_BUF);
                    w.buf_patches.push((self.code.len(), k, i));
                    self.emit(0);
                }
            }
            WatchStore::None => {}
        }
        Ok(())
    }

    /// Assign the watches' hidden state slots and buffers after the program's
    /// own (see `WatchCtx::state_patches`) and patch the stores. `Err(k)` when
    /// watch `k` does not fit.
    fn watch_alloc(&mut self, w: &mut WatchCtx) -> Result<(), usize> {
        for k in 0..w.infos.len() {
            let width = w.infos[k].width;
            match &mut w.infos[k].store {
                WatchStore::State { slot } => {
                    // The watch STORE_STATE is the narrow (u8 slot) form.
                    let s = self.alloc_state(width).map_err(|_| k)?;
                    *slot = u8::try_from(s).map_err(|_| k)?;
                }
                WatchStore::Led { buffers } => {
                    for (i, id) in buffers.iter_mut().enumerate() {
                        if self.buffers.len() >= 255 {
                            return Err(k);
                        }
                        *id = self.buffers.len() as u8;
                        let n = (width - i as u8 * 4).min(4);
                        self.buffers.push(BufferInfo { kind: 0, elem: n, comp: comp::I32, w: 0, h: 0 });
                    }
                }
                WatchStore::None => {}
            }
        }
        for &(at, k) in &w.state_patches {
            if let WatchStore::State { slot } = w.infos[k].store {
                self.code[at] = slot;
            }
        }
        for &(at, k, i) in &w.buf_patches {
            if let WatchStore::Led { buffers } = &w.infos[k].store {
                self.code[at] = buffers[i];
            }
        }
        Ok(())
    }

    fn unary(&mut self) -> Result<Ty, Diagnostic> {
        let p0 = self.p;
        let ty = self.unary_op()?;
        let dep = self.lint.taint.dep;
        self.watch_point(p0, ty, dep);
        Ok(ty)
    }

    fn unary_op(&mut self) -> Result<Ty, Diagnostic> {
        match self.cur().clone() {
            Tok::Sym('-') => {
                self.advance();
                let start = self.code.len();
                let t = self.unary()?;
                if t.is_mat() {
                    return self.emit_mat_neg(t, start);
                }
                match t {
                    Ty::Int | Ty::Fixed | Ty::Fixed8 | Ty::Fixed16 => self.emit(fx_vm_op::NEG_I),
                    _ => {
                        self.emit(fx_vm_op::NEG);
                        self.emit(t.width());
                    }
                }
                Ok(t)
            }
            Tok::Sym('!') => {
                self.advance();
                let t = self.unary()?;
                if t != Ty::Bool {
                    return self.err("! expects bool");
                }
                self.emit(fx_vm_op::LOGIC);
                self.emit(2);
                Ok(Ty::Bool)
            }
            _ => self.postfix(),
        }
    }

    fn postfix(&mut self) -> Result<Ty, Diagnostic> {
        let p0 = self.p;
        let mut ty = self.primary()?;
        // member / swizzle: .x .xyz .rgb
        while *self.cur() == Tok::Sym('.') {
            self.advance();
            let field = self.eat_ident()?;
            ty = self.emit_swizzle(ty, &field)?;
            let dep = self.lint.taint.dep;
            self.watch_point(p0, ty, dep);
        }
        Ok(ty)
    }

    fn emit_swizzle(&mut self, src: Ty, field: &str) -> Result<Ty, Diagnostic> {
        let idx = |c: char| -> Option<u8> {
            match c {
                'x' | 'r' | 's' => Some(0),
                'y' | 'g' | 't' => Some(1),
                'z' | 'b' | 'p' => Some(2),
                'w' | 'a' | 'q' => Some(3),
                _ => None,
            }
        };
        let src_w = src.width();
        let mut comps = Vec::new();
        for ch in field.chars() {
            let i = idx(ch).ok_or_else(|| self.mkdiag("bad swizzle component"))?;
            if i >= src_w {
                return self.err("swizzle component out of range");
            }
            comps.push(i);
        }
        // If this swizzle picks a SINGLE component straight off an un-swizzled
        // context vector (e.g. `led.pos.x`), carry the provenance through so the
        // component can still lower to LoadCtxFix (FUG-122). Capture before emit.
        let ctx_vec = match self.ctx_prov {
            Some(p) if p.comp == CTX_WHOLE && p.end == self.code.len() && comps.len() == 1 => {
                Some((p.id, p.start))
            }
            _ => None,
        };
        self.emit(fx_vm_op::SWIZZLE);
        self.emit(src_w);
        self.emit(comps.len() as u8);
        for c in &comps {
            self.emit(*c);
        }
        if let Some((id, start)) = ctx_vec {
            self.ctx_prov = Some(CtxProv { id, comp: comps[0], start, end: self.code.len() });
        }
        Ok(Ty::vec_of(comps.len() as u8))
    }

    /// [`Self::primary_expr`] + the lint taint of the leaf it parsed (a call or a
    /// parenthesized expression sets its own while parsing).
    fn primary(&mut self) -> Result<Ty, Diagnostic> {
        let p0 = self.p;
        let next_is_call = matches!(self.lx_toks.get(self.p + 1), Some((Tok::Sym('('), _, _)));
        let leaf = match self.cur() {
            Tok::Ident(id) if id == "led" || id == "imu" || id == "room" => {
                // The Watch class of a context field (mirrors memo.rs ctx_variance).
                let field = match self.lx_toks.get(self.p + 2) {
                    Some((Tok::Ident(f), _, _)) => f.as_str(),
                    _ => "",
                };
                let dep = match (id.as_str(), field) {
                    ("led", "pos" | "idx" | "seg" | "s" | "branch" | "uv") => lint::DEP_LED,
                    ("led", "count") | ("imu", _) | ("room", _) => lint::DEP_FRAME,
                    _ => lint::DEP_DYN,
                };
                Some(lint::Taint::dep(dep))
            }
            Tok::Ident(id) if id == "time" => Some(lint::Taint::time()),
            Tok::Ident(id) if (id == "dt" || id == "frame") && !self.syms.contains_key(id) => {
                Some(lint::Taint::dep(lint::DEP_FRAME))
            }
            Tok::Ident(id) if !next_is_call => Some(match self.syms.get(id) {
                Some(s) if matches!(s.kind, SymKind::Uniform) && s.ty != Ty::Bool => {
                    lint::Taint::uniform(id).named(id)
                }
                Some(s) if matches!(s.kind, SymKind::Uniform) => lint::Taint::dep(lint::DEP_FRAME),
                Some(s) if matches!(s.kind, SymKind::State | SymKind::Local) => {
                    let mut t = self.lint.vars.get(id).cloned().unwrap_or_default().named(id);
                    if matches!(s.kind, SymKind::State) {
                        t.dep |= lint::DEP_FRAME;
                    }
                    t
                }
                Some(s) if matches!(s.kind, SymKind::Buffer) => lint::Taint::dep(lint::DEP_DYN),
                _ => lint::Taint::default(),
            }),
            Tok::Num(..) | Tok::FixNum(..) => Some(lint::Taint::default()),
            _ => None,
        };
        let ty = self.primary_expr()?;
        if let Some(t) = leaf {
            self.lint.taint = t;
        }
        let dep = self.lint.taint.dep;
        self.watch_point(p0, ty, dep);
        Ok(ty)
    }

    fn primary_expr(&mut self) -> Result<Ty, Diagnostic> {
        match self.cur().clone() {
            Tok::Num(v, is_int) => {
                self.advance();
                let pos = self.code.len();
                let bits = if is_int { v as i32 as u32 } else { v.to_bits() };
                self.push_const(bits);
                // Record for the constant-cast fold (FUG-122).
                self.last_const = Some(ConstProv { pos, bits, is_int });
                Ok(if is_int { Ty::Int } else { Ty::Float })
            }
            Tok::FixNum(v, is_int, ty) => {
                // Exactly `fixed8(v)` & co.: push the literal, then the cast, which
                // the constant-cast fold rewrites into the fixed constant.
                self.advance();
                let pos = self.code.len();
                let bits = if is_int { v as i32 as u32 } else { v.to_bits() };
                self.push_const(bits);
                self.last_const = Some(ConstProv { pos, bits, is_int });
                self.coerce(if is_int { Ty::Int } else { Ty::Float }, ty)?;
                Ok(ty)
            }
            Tok::Ident(id) if id == "true" || id == "false" => {
                self.advance();
                self.push_const(if id == "true" { 1.0f32 } else { 0.0f32 }.to_bits());
                Ok(Ty::Bool)
            }
            Tok::Sym('(') => {
                self.advance();
                let t = self.expr()?;
                self.expect_sym(')')?;
                Ok(t)
            }
            Tok::Ident(id) if self.const_init && (id == "led" || id == "imu" || id == "room") => {
                self.not_constant(self.p, self.non_const_ident(&id))
            }
            Tok::Ident(id) if id == "led" || id == "imu" || id == "room" => {
                // namespace access: led.pos / led.idx / imu.accel ... (further
                // swizzles like led.pos.x are then handled by postfix()).
                self.advance();
                self.expect_sym('.')?;
                let field = self.eat_ident()?;
                self.emit_namespace(&id, &field)
            }
            Tok::Ident(id) => {
                self.advance();
                if *self.cur() == Tok::Sym('(') {
                    return self.call(&id);
                }
                if self.const_init {
                    return self.not_constant(self.p - 1, self.non_const_ident(&id));
                }
                if let Some(sym) = self.syms.get(&id).copied() {
                    // Buffer element read: `buf[i]` -> LoadBuf, result = elem type.
                    if matches!(sym.kind, SymKind::Buffer) {
                        if *self.cur() != Tok::Sym('[') {
                            return self.err("a buffer must be indexed: name[i]");
                        }
                        return self.buffer_index_load(sym);
                    }
                    // Indexed / struct-field access -> resolve a place and load it
                    // (a leftover `.xyz` on a vec result is swizzled by postfix()).
                    if *self.cur() == Tok::Sym('[')
                        || (matches!(sym.ty, Ty::Struct(_)) && *self.cur() == Tok::Sym('.'))
                    {
                        let place = self.parse_access(sym)?;
                        self.emit_load_place(&place)?;
                        return Ok(place.ty);
                    }
                    // Whole composite value (e.g. RHS of `Agent a = other;`).
                    if matches!(sym.ty, Ty::Struct(_) | Ty::Array(_)) {
                        let place = Place {
                            kind: sym.kind,
                            base: sym.slot,
                            off: 0,
                            dynamic: false,
                            stride: 0,
                            count: 0,
                            ty: sym.ty,
                            width: self.ty_width(sym.ty),
                        };
                        self.emit_load_place(&place)?;
                        return Ok(sym.ty);
                    }
                }
                self.load_ident(&id)
            }
            other => self.err(format!("unexpected {other:?} in expression")),
        }
    }

    fn load_ident(&mut self, id: &str) -> Result<Ty, Diagnostic> {
        // context globals
        match id {
            "time" | "dt" | "frame" => {
                let cid = match id {
                    "time" => fx_ctx::TIME,
                    "dt" => fx_ctx::DT,
                    _ => fx_ctx::FRAME,
                };
                let start = self.code.len();
                self.emit(fx_vm_op::LOAD_CTX);
                self.emit(cid);
                self.ctx_prov = Some(CtxProv { id: cid, comp: 0, start, end: self.code.len() });
                return Ok(Ty::Float);
            }
            _ => {}
        }
        // led.* accessed as `led` then `.field` — but `led` alone is invalid;
        // support the common `led.pos` etc. via a pseudo where `led` primary
        // isn't allowed. Instead handle `led` specially below in member access.
        let sym = *self.syms.get(id).ok_or_else(|| self.mkdiag(&format!("unknown identifier '{id}'")))?;
        let opc = match sym.kind {
            SymKind::Uniform => fx_vm_op::LOAD_UNIFORM,
            SymKind::State => fx_vm_op::LOAD_STATE,
            SymKind::Local => fx_vm_op::LOAD_LOCAL,
            SymKind::Buffer => return self.err("a buffer must be indexed: name[i]"),
        };
        self.emit_slot_op(opc, sym.slot, sym.ty.width());
        Ok(sym.ty)
    }

    fn call(&mut self, name: &str) -> Result<Ty, Diagnostic> {
        if self.const_init && Self::ty_from_ident(name).is_none() && !CONST_BUILTINS.contains(&name) {
            let what = if self.funcs.contains_key(name) {
                format!("`{name}()` is a helper function call")
            } else {
                format!("`{name}()` is not a constant function")
            };
            return self.not_constant(self.p - 1, what);
        }
        self.expect_sym('(')?;
        // Trigger ops take the trigger's NAME.
        if name == "fired" || name == "fire" {
            return self.trigger_call(name);
        }
        // phase_step(ph, speed) takes the state variable's NAME (D-678).
        // phase_sync(ph, speed) too (D-684).
        if name == "phase_step" || name == "phase_sync" {
            return self.phase_step_call(name == "phase_sync");
        }
        // i2c_prefetch(addr, reg, n) (D-864): ONE bus transaction reads registers
        // reg..reg+n of device `addr`; this poll's i2c_read8/16/16s of those
        // registers are then answered from it, not the bus. An I2cWrite of
        // [reg, n] to the pseudo device 0x80 | addr (no 7-bit address reaches
        // it; 0x80..0x83 are GPIO_DEV / UART_DEV / BLOB_DEV / PRESENT_DEV, below
        // 0x80 | 0x08, the first real address), so the VM needs no new opcode: the
        // driver host does the read and serves the window. -> 1 on success.
        if name == "i2c_prefetch" {
            for k in 0..3 {
                let t = self.expr()?;
                if t != Ty::Int {
                    return self.err("i2c_prefetch(addr, reg, n): arguments must be int (wrap with int(...))");
                }
                if k == 0 {
                    self.push_const(I2C_PREFETCH_DEV as u32);
                    self.emit(fx_vm_op::ADD_I);
                }
                if k < 2 {
                    self.expect_sym(',')?;
                }
            }
            self.expect_sym(')')?;
            self.lint.taint = self.lint.builtin(name);
            self.emit(fx_vm_op::I2C_WRITE);
            return Ok(Ty::Int);
        }
        // GPIO driver intrinsics (docs/design/lamp-power.md): the I2C ops aimed at
        // the pseudo device GPIO_DEV (no 7-bit I2C address reaches 0x80), which
        // the driver host routes to the pins. gpio_read(pin) -> 0 / 1 (-1 when
        // unavailable); gpio_mode(pin, mode) (0 input, 1 input + pull-up, 2 input
        // + pull-down) -> 1 when applied. Only live in a driver's poll().
        if name == "gpio_read" || name == "gpio_mode" {
            self.push_const(GPIO_DEV as u32);
            let args = self.call_args()?;
            self.expect_sym(')')?;
            self.lint.taint = self.lint.builtin(name);
            self.lint.taint.dep |= lint::DEP_DYN;
            if args.iter().any(|a| !matches!(a, Ty::Int)) {
                return self.err("gpio arguments must be int (wrap with int(...))");
            }
            if name == "gpio_read" {
                self.need(&args, 1)?;
                // reg = pin; the read's "mode" byte 1 = one byte.
                self.emit(fx_vm_op::I2C_READ);
                self.emit(1);
            } else {
                self.need(&args, 2)?;
                // reg = pin, val = mode.
                self.emit(fx_vm_op::I2C_WRITE);
            }
            return Ok(Ty::Int);
        }
        // UART and blob driver intrinsics (docs/design/sensor-core.md §8.3): like the GPIO ones, I2C
        // ops aimed at pseudo devices outside the 7-bit range (UART_DEV, BLOB_DEV) that the
        // driver host routes to a half-duplex UART and to a payload uploaded with
        // driver_blob. A fixed register, when the intrinsic has one, is pushed before the
        // arguments, so `uart_tx(b)` is `i2c_write(UART_DEV, 1, b)`.
        if let Some(&(_, dev, reg, nargs, read_mode)) = PSEUDO_DEV_INTRINSICS.iter().find(|p| p.0 == name) {
            self.push_const(dev as u32);
            if let Some(r) = reg {
                self.push_const(r as u32);
            }
            let args = self.call_args()?;
            self.expect_sym(')')?;
            self.lint.taint = self.lint.builtin(name);
            if args.iter().any(|a| !matches!(a, Ty::Int)) {
                return self.err(format!("{name}() arguments must be int (wrap with int(...))"));
            }
            self.need(&args, nargs)?;
            match read_mode {
                Some(m) => {
                    self.emit(fx_vm_op::I2C_READ);
                    self.emit(m);
                }
                None => self.emit(fx_vm_op::I2C_WRITE),
            }
            return Ok(Ty::Int);
        }
        // LED group queries take a group NAME in quotes (a link-time import).
        if GROUP_FUNCS.iter().any(|g| g.0 == name) {
            let ty = self.group_call(name)?;
            self.lint.taint = lint::Taint::default();
            return Ok(ty);
        }
        // Texture ops take a texture NAME (not a value) as their first argument.
        if name == "sample" || name == "paint" {
            let ty = self.texture_call(name)?;
            self.lint.taint = lint::Taint::dep(lint::DEP_DYN);
            return Ok(ty);
        }
        // Type constructor: scalar cast (float/int/fixed) or vecN.
        if let Some(cty) = Self::ty_from_ident(name) {
            if cty.is_scalar() {
                // (the cast keeps its argument's lint taint)
                let at = self.expr()?;
                self.expect_sym(')')?;
                if !at.is_scalar() {
                    return self.err(format!("{name}() expects a scalar"));
                }
                self.coerce(at, cty)?;
                return Ok(cty);
            }
            if cty.is_mat() {
                return self.mat_ctor(cty);
            }
            let w = cty.width();
            let mut got = 0u8;
            let mut taint = lint::Taint::default();
            loop {
                let at = self.expr()?;
                if at.is_mat() {
                    return self.err(format!("{name}() cannot take a matrix; index a column (m[0])"));
                }
                taint = taint.union(std::mem::take(&mut self.lint.taint));
                if at.is_scalar() {
                    // vec components are float
                    if at != Ty::Float {
                        self.coerce(at, Ty::Float)?;
                    }
                    got += 1;
                } else {
                    got += at.width();
                }
                if *self.cur() == Tok::Sym(',') {
                    self.advance();
                } else {
                    break;
                }
            }
            self.expect_sym(')')?;
            if got == 1 && w > 1 {
                self.broadcast_top(w);
            } else if got != w {
                return self.err(format!("{name}() needs {w} components, got {got}"));
            }
            self.lint.taint = taint;
            return Ok(cty);
        }
        // user-defined function (define-before-use)
        if let Some(f) = self.funcs.get(name).cloned() {
            let mut taint = lint::Taint::default();
            for (i, pty) in f.params.iter().enumerate() {
                if i > 0 {
                    self.expect_sym(',')?;
                }
                let at = self.expr()?;
                taint = taint.union(std::mem::take(&mut self.lint.taint));
                self.coerce(at, *pty)?;
            }
            self.expect_sym(')')?;
            // A helper's result: Dynamic for the Watch class (it may read
            // anything), like the memo pass treats a call.
            taint.dep |= lint::DEP_DYN;
            self.lint.taint = taint;
            self.emit(fx_vm_op::CALL);
            self.emit_u16(f.entry);
            return Ok(f.ret);
        }
        // built-in functions
        let (_, call_line, call_col) = self.lx_toks[self.p.saturating_sub(2)];
        let args = self.call_args()?;
        self.expect_sym(')')?;
        self.lint.taint = self.lint.builtin(name);
        self.warn_builtin_call(name, &args, call_line, call_col);
        self.emit_builtin(name, &args)
    }

    /// `sample(tex, uv)` bilinearly samples a 2D texture at uv (vec2, 0..1) →
    /// its element type; `paint(tex, uv, color)` writes the nearest texel →
    /// void. The `(` is already consumed. `tex` must be a `texture`-declared
    /// buffer (kind 1).
    fn texture_call(&mut self, name: &str) -> Result<Ty, Diagnostic> {
        let tex_name = self.eat_ident()?;
        let sym = *self
            .syms
            .get(&tex_name)
            .ok_or_else(|| self.mkdiag(&format!("unknown texture '{tex_name}'")))?;
        if !matches!(sym.kind, SymKind::Buffer) || self.buffers[sym.slot as usize].kind != 1 {
            return self.err(format!(
                "{name}(): '{tex_name}' must be a 2D texture (declare with `texture <elem> {tex_name}(w, h);`)"
            ));
        }
        self.expect_sym(',')?;
        let uvt = self.expr()?;
        self.coerce(uvt, Ty::Vec2)?;
        // Sampling always dequantizes to a FLOAT colour (the packed precision is
        // a storage detail), so the result type is a float scalar/vec of the
        // element's component count — likewise paint() takes a float colour.
        let fty = Ty::vec_of(self.buffers[sym.slot as usize].elem);
        if name == "sample" {
            self.expect_sym(')')?;
            self.emit(fx_vm_op::SAMPLE_TEX);
            self.emit(sym.slot as u8);
            Ok(fty)
        } else {
            self.expect_sym(',')?;
            let ct = self.expr()?;
            self.coerce(ct, fty)?;
            self.expect_sym(')')?;
            self.emit(fx_vm_op::PAINT_TEX);
            self.emit(sym.slot as u8);
            Ok(Ty::Void)
        }
    }

    /// `in_group("p")` / `group_index("p")` / `group_count("p")` / `group_t("p")`
    /// / `group_child_t("p")` (docs/design/led-groups.md): one string literal,
    /// the group path. Emits `CallImport slot` (the `(` is already consumed),
    /// interning `"<fn>:<path>"` into the core's import table.
    fn group_call(&mut self, name: &str) -> Result<Ty, Diagnostic> {
        let usage = format!("{name}() takes one group name in quotes, e.g. {name}(\"tips\")");
        let path = match self.cur().clone() {
            Tok::Str(p) => p,
            _ => return self.err(usage),
        };
        self.advance();
        if *self.cur() != Tok::Sym(')') {
            return self.err(usage);
        }
        if !groups::valid_path(&path) {
            return self.err(format!(
                "group name '{path}': use 1-4 dot-separated names of a-z, 0-9 and _ (e.g. \"tips.tip3\")"
            ));
        }
        let &(_, class, ret, _) = GROUP_FUNCS.iter().find(|g| g.0 == name).expect("a group function");
        if self.cur_fn == "poll" {
            return self.err("group queries are not available in drivers");
        }
        if class == IMPORT_LED_CONST && !self.in_per_led_code() {
            return self.err(format!(
                "{name}() reads the current LED: call it in shade() or in a function shade() calls"
            ));
        }
        self.advance(); // ')'
        let slot = match self.imports.iter().position(|i| i.func == name && i.path == path) {
            Some(s) => s,
            None => {
                if self.imports.len() >= MAX_IMPORTS {
                    return self.err(format!(
                        "too many group queries ({} > {MAX_IMPORTS}): reuse names or combine groups",
                        self.imports.len() + 1
                    ));
                }
                self.imports.push(ImportInfo {
                    slot: self.imports.len() as u8,
                    func: name.to_string(),
                    path,
                    class,
                    ret,
                });
                self.imports.len() - 1
            }
        };
        self.emit(fx_vm_op::CALL_IMPORT);
        self.emit(slot as u8);
        Ok(match ret {
            IMPORT_RET_BOOL => Ty::Bool,
            IMPORT_RET_INT => Ty::Int,
            _ => Ty::Float,
        })
    }

    /// Parse a builtin's arguments; their lint taints land in `lint.arg_taints`.
    fn call_args(&mut self) -> Result<Vec<Ty>, Diagnostic> {
        let mut args = Vec::new();
        let mut taints = Vec::new();
        self.call_lits.clear();
        if *self.cur() == Tok::Sym(')') {
            self.lint.arg_taints = taints;
            return Ok(args);
        }
        let mut lits = Vec::new();
        loop {
            let start = self.code.len();
            args.push(self.expr()?);
            taints.push(std::mem::take(&mut self.lint.taint));
            lits.push(self.float_lit_since(start));
            self.call_lits = lits.clone();
            if *self.cur() == Tok::Sym(',') {
                self.advance();
            } else {
                break;
            }
        }
        self.lint.arg_taints = taints;
        Ok(args)
    }

    /// Perf warnings for one built-in call (see `Compiled::warnings`).
    fn warn_builtin_call(&mut self, name: &str, args: &[Ty], line: u32, col: u32) {
        if !self.in_per_led_code() {
            return;
        }
        let lits = std::mem::take(&mut self.call_lits);
        // Builtins with an integer path that a float-literal argument knocks
        // back onto soft-float (all args must share the fixed type).
        if matches!(name, "min" | "max" | "clamp" | "mix" | "step" | "mod" | "atan2" | "pow" | "hsv2rgb")
            && args.iter().all(|a| a.width() == 1)
        {
            let pairs: Vec<(Ty, Option<f32>)> =
                args.iter().zip(lits.iter().chain(std::iter::repeat(&None))).map(|(t, l)| (*t, *l)).collect();
            self.warn_fixed_float_literal(&format!("{name}()"), &pairs, line, col);
        }
        // pow with a small constant exponent: ~1,800 cycles of soft-float for
        // what a multiply (or a sqrt) does.
        if name == "pow" && args.len() == 2 && args[0].fixed_frac().is_none() {
            if let Some(Some(e)) = lits.get(1) {
                let hint = match *e {
                    x if x == 2.0 => Some("x * x"),
                    x if x == 3.0 => Some("x * x * x"),
                    x if x == 4.0 => Some("(x * x) * (x * x)"),
                    x if x == 0.5 => Some("sqrt(x)"),
                    _ => None,
                };
                if let Some(h) = hint {
                    self.warn_at(
                        line,
                        col,
                        format!(
                            "{PERF_WARNING_PREFIX}pow(x, {}) costs ~1,800 cycles per LED on the FPU-less device; write {h}",
                            fmt_lit(*e)
                        ),
                    );
                }
            }
        }
    }

    /// Convert every scalar int/fixed arg already on the stack (in call order,
    /// last = top) to float IN PLACE, so a float-only builtin never reinterprets a
    /// scaled-integer word as f32. Scalar coercion doesn't change slot width, so
    /// coercing from the top down keeps the depths valid; a non-top arg is rotated
    /// up with Swap, coerced, and rotated back.
    fn floaten_args(&mut self, tys: &[Ty]) -> Result<(), Diagnostic> {
        for i in (0..tys.len()).rev() {
            let t = tys[i];
            if t.width() == 1 && t.fixed_frac().is_some() {
                let above: u8 = tys[i + 1..].iter().map(|a| a.width()).sum();
                if above == 0 {
                    self.coerce(t, Ty::Float)?;
                } else {
                    self.emit2(fx_vm_op::SWAP, 1);
                    self.emit(above);
                    self.coerce(t, Ty::Float)?;
                    self.emit2(fx_vm_op::SWAP, above);
                    self.emit(1);
                }
            }
        }
        Ok(())
    }

    fn emit_builtin(&mut self, name: &str, args: &[Ty]) -> Result<Ty, Diagnostic> {
        use fx_vm_op::*;
        if matches!(name, "transpose" | "transform") {
            return self.emit_mat_builtin(name, args);
        }
        if args.iter().any(|a| a.is_mat()) {
            return self.err(format!(
                "{name}() does not take a matrix (matrices support * + - /, transpose(), transform(), m[c] and m[c][r])"
            ));
        }
        // atan(y) / atan(y, x): GLSL's names. One argument lowers to atan2(y, 1.0)
        // (= atan(y), the principal value); two are atan2 itself. No new opcode.
        if name == "atan" {
            return match args.len() {
                1 => {
                    let w = args[0].width();
                    self.floaten_args(args)?;
                    self.push_const(1.0f32.to_bits());
                    if w > 1 {
                        self.broadcast_top(w);
                    }
                    self.emit(BIN_MATH);
                    self.emit(5);
                    self.emit(w);
                    Ok(Ty::vec_of(w))
                }
                2 => self.emit_builtin("atan2", args),
                _ => self.err("atan(y) or atan(y, x)"),
            };
        }
        // FUG-122 — strictly-integer/fixed colour output. `rgb`/`rgb8` and
        // `hsv2rgb`/`palette*` on fixed args produce a `Ty::Color` (3 channel
        // slots holding scaled integers) that shade()'s return lowers to
        // RetRgbFix/RetRgb8 — no clamp01()*255 soft-float. Intercepted before the
        // float floaten_args path so a fixed colour never round-trips through f32.
        let same_fixed = |a: &[Ty]| -> Option<u8> {
            match a.first().and_then(|t| t.fixed_frac()) {
                Some(f) if f > 0 && a.iter().all(|t| t.width() == 1 && *t == a[0]) => Some(f as u8),
                _ => None,
            }
        };
        if name == "rgb8" {
            if args.len() != 3 || !args.iter().all(|a| matches!(a, Ty::Int | Ty::Bool)) {
                return self.err("rgb8(r, g, b): 3 int channels in 0..255");
            }
            return Ok(Ty::Color(COLOR_I8));
        }
        if name == "rgb" {
            let Some(_frac) = same_fixed(args) else {
                return self.err("rgb(r, g, b): 3 channels of the same fixed type (e.g. fixed16)");
            };
            if args.len() != 3 {
                return self.err("rgb(r, g, b) takes 3 channels");
            }
            return Ok(Ty::Color(same_fixed(args).unwrap()));
        }
        if matches!(name, "hsv2rgb" | "palette0" | "palette1" | "palette2") {
            if let Some(frac) = same_fixed(args) {
                match name {
                    "hsv2rgb" => {
                        if args.len() != 3 {
                            return self.err("hsv2rgb(h, s, v) — pass 3 fixed scalars for the fixed path");
                        }
                        self.emit2(HSV2RGB_FIX, frac);
                    }
                    _ => {
                        if args.len() != 1 {
                            return self.err("palette expects 1 arg");
                        }
                        let id = name.as_bytes()[7] - b'0';
                        self.emit(PALETTE_FIX);
                        self.emit(id);
                        self.emit(frac);
                    }
                }
                return Ok(Ty::Color(frac));
            }
            // else: not all-fixed → fall through to the float path below.
        }
        // Fixed scalar transcendentals with no earlier native handler: sqrt/tan/
        // log (unary) and atan2/pow (binary) on a fixed arg use the integer LUT
        // opcodes instead of the soft-float UN_MATH/BIN_MATH path.
        if matches!(name, "sqrt" | "tan" | "log") {
            if let (Some(&a), true) = (args.first(), args.len() == 1) {
                if let (1, Some(frac)) = (a.width(), a.fixed_frac()) {
                    if frac > 0 {
                        let op = match name {
                            "sqrt" => SQRT_FIX,
                            "tan" => TAN_FIX,
                            _ => LOG_FIX,
                        };
                        self.emit2(op, frac as u8);
                        return Ok(a);
                    }
                }
            }
        }
        if matches!(name, "atan2" | "pow")
            && args.len() == 2
            && args[0] == args[1]
            && args[0].width() == 1
        {
            if let Some(frac) = args[0].fixed_frac() {
                if frac > 0 {
                    let op = if name == "atan2" { ATAN2_FIX } else { POW_FIX };
                    self.emit2(op, frac as u8);
                    return Ok(args[0]);
                }
            }
        }
        // Float-only builtins: an int/fixed arg is CONVERTED to float (never
        // reinterpreted). Unary sqrt/log/tan and sin/cos/exp are handled below
        // (the latter with a fixed LUT); these are the multi-arg / vector ones.
        if matches!(
            name,
            "smoothstep"
                | "dot"
                | "cross"
                | "length"
                | "normalize"
                | "distance"
                | "hsv2rgb"
                | "palette0"
                | "palette1"
                | "palette2"
        ) {
            self.floaten_args(args)?;
        }
        // Reduced-precision transcendentals (FUG-10): sin/cos/exp on a fixed8 /
        // fixed16 argument compile to the pure-integer LUT opcodes — no
        // soft-float. sin/cos take the angle in TURNS (1.0 = 2π); exp saturates
        // to the ±2 range. Other scalar/vector args stay on the float path below.
        if matches!(name, "sin" | "cos" | "exp") {
            let a = self.arg1(args)?;
            let frac = match a {
                Ty::Fixed8 => Some(6u8),
                Ty::Fixed16 => Some(14),
                Ty::Fixed => Some(16),
                _ => None,
            };
            if let Some(frac) = frac {
                let op = match name {
                    "sin" => SIN_FIX,
                    "cos" => COS_FIX,
                    _ => EXP_FIX,
                };
                self.emit(op);
                self.emit(frac);
                return Ok(a);
            }
        }
        // Native integer/fixed unary — operate on the scaled-integer stack word
        // directly (no soft-float, no reinterpreting the bits as f32). abs works on
        // int + every fixed format; sign/floor/ceil/fract carry a `frac` operand
        // (frac 0 makes floor/ceil identity and fract 0, exactly int semantics).
        if matches!(name, "abs" | "sign" | "floor" | "ceil" | "fract") {
            let a = self.arg1(args)?;
            if let (1, Some(frac)) = (a.width(), a.fixed_frac()) {
                match name {
                    "abs" => self.emit(ABS_I),
                    "sign" => self.emit2(SIGN_I, frac as u8),
                    "floor" => self.emit2(FLOOR_FIX, frac as u8),
                    "ceil" => self.emit2(CEIL_FIX, frac as u8),
                    _ => self.emit2(FRACT_FIX, frac as u8),
                }
                return Ok(a);
            }
        }
        let unary = |f: u8| (UN_MATH, f);
        let un = match name {
            "sin" => Some(unary(0)),
            "cos" => Some(unary(1)),
            "abs" => Some(unary(2)),
            "floor" => Some(unary(3)),
            "ceil" => Some(unary(4)),
            "fract" => Some(unary(5)),
            "sqrt" => Some(unary(6)),
            "exp" => Some(unary(7)),
            "log" => Some(unary(8)),
            "sign" => Some(unary(9)),
            "tan" => Some(unary(10)),
            _ => None,
        };
        if let Some((opc, f)) = un {
            let mut a = self.arg1(args)?;
            // These are float-only (sqrt/log/tan/sign/fract/…, and sin/cos/exp on
            // a non-fixed8/16 arg). A scalar int/fixed arg must be CONVERTED to
            // float (not reinterpreted bit-for-bit), which the native abs/floor/
            // ceil handled above already avoided.
            if a.width() == 1 && a.fixed_frac().is_some() {
                self.coerce(a, Ty::Float)?;
                a = Ty::Float;
            }
            self.emit(opc);
            self.emit(f);
            self.emit(a.width());
            return Ok(a);
        }
        let bin = match name {
            "min" => Some(0u8),
            "max" => Some(1),
            "pow" => Some(2),
            "mod" => Some(3),
            "step" => Some(4),
            "atan2" => Some(5),
            _ => None,
        };
        if let Some(f) = bin {
            self.need(args, 2)?;
            let w = args[0].width();
            if args[1].width() != w {
                return self.err(format!("{name}() width mismatch"));
            }
            // Native integer/fixed compare/select/modulo/step — both args must be
            // the SAME int/fixed type (same scale) so the integer op is exact.
            if args[0] == args[1] && w == 1 && args[0].fixed_frac().is_some() {
                let frac = args[0].fixed_frac().unwrap() as u8;
                match name {
                    "min" => {
                        self.emit(MIN_I);
                        return Ok(args[0]);
                    }
                    "max" => {
                        self.emit(MAX_I);
                        return Ok(args[0]);
                    }
                    "mod" => {
                        self.emit(MOD_I);
                        return Ok(args[0]);
                    }
                    "step" => {
                        self.emit2(STEP_I, frac);
                        return Ok(args[0]);
                    }
                    _ => {} // pow/atan2: no integer path — fall to the float BinMath
                }
            }
            // Float path (all-float, mixed types, or pow/atan2): convert any
            // int/fixed arg to float first — never reinterpret its bits.
            self.floaten_args(args)?;
            self.emit(BIN_MATH);
            self.emit(f);
            self.emit(w);
            return Ok(Ty::vec_of(w));
        }
        match name {
            "clamp" => {
                self.need(args, 3)?;
                let w = args[0].width();
                // Native int/fixed clamp when x, lo, hi are all the same int/fixed
                // scalar type (compare/select on the scaled integer word).
                if args[0] == args[1] && args[1] == args[2] && w == 1 && args[0].fixed_frac().is_some()
                {
                    self.emit(CLAMP_I);
                    return Ok(args[0]);
                }
                // Mixed / float: convert any int/fixed arg to float, never reinterpret.
                self.floaten_args(args)?;
                // GLSL's clamp(vecN, float, float) / clamp(vecN, vecN, float): CLAMP n
                // pops n slots for EACH of x, lo, hi, so a scalar bound must be
                // broadcast first. Without this the VM popped past the operand stack
                // (index-out-of-bounds panic = a hung player on the device).
                let (lw, hw) = (args[1].width(), args[2].width());
                if lw != w || hw != w {
                    if w == 1 || !(lw == 1 || lw == w) || !(hw == 1 || hw == w) {
                        return self.err("clamp(x, lo, hi): lo and hi must be scalars or match x's width");
                    }
                    if hw == 1 {
                        self.broadcast_top(w); // [x, lo(lw), hi(w)]
                    }
                    if lw == 1 {
                        // [x, lo, hi(w)] -> [x, hi(w), lo] -> [x, hi(w), lo(w)] -> [x, lo(w), hi(w)]
                        self.emit2(SWAP, 1);
                        self.emit(w);
                        self.broadcast_top(w);
                        self.emit2(SWAP, w);
                        self.emit(w);
                    }
                }
                self.emit(CLAMP);
                self.emit(w);
                Ok(Ty::vec_of(w))
            }
            "mix" => {
                self.need(args, 3)?;
                let w = args[0].width();
                if args[2].width() != 1 {
                    return self.err("mix(a,b,t): t must be scalar");
                }
                // Native fixed lerp when a, b, t are all the same fixed type
                // (frac > 0 — an int `t` isn't a fraction). a + ((b-a)*t >> frac).
                if args[0] == args[1]
                    && args[1] == args[2]
                    && matches!(args[0], Ty::Fixed8 | Ty::Fixed16 | Ty::Fixed)
                {
                    self.emit2(MIX_FIX, args[0].fixed_frac().unwrap() as u8);
                    return Ok(args[0]);
                }
                self.floaten_args(args)?;
                self.emit(MIX);
                self.emit(w);
                Ok(Ty::vec_of(w))
            }
            "smoothstep" => {
                self.need(args, 3)?;
                let w = args[0].width();
                self.emit(SMOOTHSTEP);
                self.emit(w);
                Ok(Ty::vec_of(w))
            }
            "dot" => {
                self.need(args, 2)?;
                self.emit(DOT);
                self.emit(args[0].width());
                Ok(Ty::Float)
            }
            "cross" => {
                self.need(args, 2)?;
                self.emit(CROSS);
                self.emit(3);
                Ok(Ty::Vec3)
            }
            "length" => {
                let a = self.arg1(args)?;
                self.emit(LENGTH);
                self.emit(a.width());
                Ok(Ty::Float)
            }
            "normalize" => {
                let a = self.arg1(args)?;
                self.emit(NORMALIZE);
                self.emit(a.width());
                Ok(a)
            }
            "distance" => {
                self.need(args, 2)?;
                self.emit(DISTANCE);
                self.emit(args[0].width());
                Ok(Ty::Float)
            }
            "hsv2rgb" => {
                // Accept hsv2rgb(vec3) OR hsv2rgb(h, s, v). Three scalar args are
                // already three contiguous stack slots — exactly the vec3(h,s,v)
                // that HSV2RGB pops — so no MakeVec is needed either way.
                let ok = (args.len() == 1 && args[0].width() == 3)
                    || (args.len() == 3 && args.iter().all(|a| a.width() == 1));
                if !ok {
                    return self.err("hsv2rgb expects a vec3 or (h, s, v)");
                }
                self.emit(HSV2RGB);
                Ok(Ty::Vec3)
            }
            "hash" => {
                let a = self.arg1(args)?;
                if a.width() == 3 {
                    self.emit(HASH3);
                } else {
                    self.emit(HASH1);
                }
                Ok(Ty::Float)
            }
            "palette" => {
                // palette(id_const, t)
                self.need(args, 2)?;
                // The id const was emitted as PushConst; we need it inline. For
                // v1, require the last emitted for arg0 to be a small int const.
                self.err("use palette_lookup(int, float) — id must be a literal (v1: use palette0/1/2)")
            }
            "palette0" | "palette1" | "palette2" => {
                self.arg1(args)?;
                let id = name.as_bytes()[7] - b'0';
                self.emit(PALETTE);
                self.emit(id);
                Ok(Ty::Vec3)
            }
            // -- topology graph queries (agentic/graph-walking effects) --------
            // All take integer indices; seg_len returns float, the rest return
            // an int (segment/node id, degree, side). The args are already on the
            // stack; GraphQuery pops them per its kind. See fx_vm::gq.
            "seg_count" => {
                self.need(args, 0)?;
                self.emit(GRAPH_QUERY);
                self.emit(0);
                Ok(Ty::Int)
            }
            "seg_len" => {
                self.graph_int_args(args, 1)?;
                self.emit(GRAPH_QUERY);
                self.emit(1);
                Ok(Ty::Float)
            }
            "seg_node" => {
                self.graph_int_args(args, 2)?;
                self.emit(GRAPH_QUERY);
                self.emit(2);
                Ok(Ty::Int)
            }
            "node_deg" => {
                self.graph_int_args(args, 1)?;
                self.emit(GRAPH_QUERY);
                self.emit(3);
                Ok(Ty::Int)
            }
            "node_seg" => {
                self.graph_int_args(args, 2)?;
                self.emit(GRAPH_QUERY);
                self.emit(4);
                Ok(Ty::Int)
            }
            "node_side" => {
                self.graph_int_args(args, 2)?;
                self.emit(GRAPH_QUERY);
                self.emit(5);
                Ok(Ty::Int)
            }
            // Settable geodesic source (flood from any endpoint / agents):
            "term_count" => {
                self.need(args, 0)?;
                self.emit(GRAPH_QUERY);
                self.emit(6);
                Ok(Ty::Int)
            }
            "term" => {
                self.graph_int_args(args, 1)?;
                self.emit(GRAPH_QUERY);
                self.emit(7);
                Ok(Ty::Int)
            }
            // flood_from(node): set the geodesic source; led.dist then reports
            // distance from `node`. Void — call it in update(), once per cycle.
            "flood_from" => {
                self.graph_int_args(args, 1)?;
                self.emit(FLOOD_FROM);
                Ok(Ty::Void)
            }
            // -- I2C driver intrinsics (FUG-107) -------------------------------
            // Only live inside a driver's poll() (the VM has no bus elsewhere:
            // reads return -1, writes 0). int args (7-bit address, register,
            // byte); results are int: the ACK (1/0), a byte, a big-endian u16, or
            // with i2c_read16s a sign-extended i16 (MEMS sensor words).
            "i2c_write" => {
                self.i2c_int_args(args, 3)?;
                self.emit(I2C_WRITE);
                Ok(Ty::Int)
            }
            "i2c_read8" | "i2c_read16" | "i2c_read16s" => {
                self.i2c_int_args(args, 2)?;
                self.emit(I2C_READ);
                self.emit(match name { "i2c_read8" => 1, "i2c_read16" => 2, _ => 0x82 });
                Ok(Ty::Int)
            }
            _ => self.err(format!("unknown function '{name}'")),
        }
    }

    fn arg1(&mut self, args: &[Ty]) -> Result<Ty, Diagnostic> {
        self.need(args, 1)?;
        Ok(args[0])
    }
    fn need(&self, args: &[Ty], n: usize) -> Result<(), Diagnostic> {
        if args.len() != n {
            Err(self.mkdiag(&format!("expected {n} arguments, got {}", args.len())))
        } else {
            Ok(())
        }
    }

    /// Validate a graph-query's args: exactly `n`, each a scalar `int` (they are
    /// integer indices the GraphQuery opcode pops). No coercion — wrap a
    /// non-int index in `int(...)` at the call site.
    fn i2c_int_args(&self, args: &[Ty], n: usize) -> Result<(), Diagnostic> {
        self.need(args, n)?;
        if args.iter().any(|a| !matches!(a, Ty::Int)) {
            return Err(self.mkdiag("i2c arguments must be int (wrap with int(...))"));
        }
        Ok(())
    }

    fn graph_int_args(&self, args: &[Ty], n: usize) -> Result<(), Diagnostic> {
        self.need(args, n)?;
        if args.iter().any(|a| !matches!(a, Ty::Int)) {
            return Err(self.mkdiag("graph query arguments must be int (wrap with int(...))"));
        }
        Ok(())
    }

    fn emit_namespace(&mut self, ns: &str, field: &str) -> Result<Ty, Diagnostic> {
        let (id, ty) = match (ns, field) {
            ("led", "pos") => (fx_ctx::LED_POS, Ty::Vec3),
            ("led", "idx") => (fx_ctx::LED_IDX, Ty::Float),
            ("led", "count") => (fx_ctx::LED_COUNT, Ty::Float),
            ("led", "seg") => (fx_ctx::LED_SEG, Ty::Float),
            ("led", "s") => (fx_ctx::LED_S, Ty::Float),
            ("led", "dist") => (fx_ctx::LED_DIST, Ty::Float),
            ("led", "uv") => (fx_ctx::LED_UV, Ty::Vec2),
            // Room frame (multi-fixture): == led.pos while the fixture is unposed.
            ("led", "room") => (fx_ctx::LED_ROOM, Ty::Vec3),
            ("room", "min") => (fx_ctx::ROOM_MIN, Ty::Vec3),
            ("room", "max") => (fx_ctx::ROOM_MAX, Ty::Vec3),
            ("led", "branch") => (fx_ctx::LED_BRANCH, Ty::Bool),
            ("imu", "accel") => (fx_ctx::IMU_ACCEL, Ty::Vec3),
            ("imu", "gyro") => (fx_ctx::IMU_GYRO, Ty::Vec3),
            _ => return self.err(format!("no field {ns}.{field}")),
        };
        let start = self.code.len();
        self.emit(fx_vm_op::LOAD_CTX);
        self.emit(id);
        if id == fx_ctx::LED_UV {
            self.uses_uv = true; // host must compute the per-LED uv projection
        }
        if matches!(id, fx_ctx::LED_ROOM | fx_ctx::ROOM_MIN | fx_ctx::ROOM_MAX) {
            self.uses_room = true; // host must fetch the room-frame position / box
        }
        // Record provenance for the LoadCtxFix peephole. A scalar field is already
        // reducible (comp 0); a vector waits for a `.x/.y/.z` swizzle to pin comp.
        let comp = if ty.is_scalar() || ty == Ty::Bool { 0 } else { CTX_WHOLE };
        self.ctx_prov = Some(CtxProv { id, comp, start, end: self.code.len() });
        Ok(ty)
    }

    /// Coerce the value on TOP of the stack from `from` to `to`, emitting a
    /// conversion op if the scalar numeric representation differs.
    fn coerce(&mut self, from: Ty, to: Ty) -> Result<(), Diagnostic> {
        if from == to {
            return Ok(());
        }
        // A fixed colour must be returned straight from shade(); it can't be
        // mixed back into scalar/vector math (FUG-122).
        if matches!(from, Ty::Color(_)) {
            return self.err(
                "a fixed colour (rgb()/rgb8()/hsv2rgb()/palette on fixed args) must be returned \
                 directly from shade()",
            );
        }
        // Constant-cast fold: converting a just-pushed numeric literal to a
        // fixed/int type is done at compile time (rewrite the const) so no
        // per-iteration soft-float conversion runs (FUG-122).
        if let Some(k) = self.last_const {
            let want = to.fixed_frac(); // Some(frac) for int/fixed targets
            if k.pos + 3 == self.code.len() && from.is_scalar() {
                if let Some(frac) = want {
                    let val = if k.is_int {
                        k.bits as i32 as f64
                    } else {
                        f32::from_bits(k.bits) as f64
                    };
                    let folded = (val * (1u64 << frac) as f64) as i32 as u32;
                    let idx = self.const_word(folded);
                    self.code[k.pos + 1..k.pos + 3].copy_from_slice(&idx.to_le_bytes());
                    self.last_const = None;
                    return Ok(());
                } else if to == Ty::Float && k.is_int {
                    // int literal -> float: fold to the float bit pattern.
                    let folded = (k.bits as i32 as f32).to_bits();
                    let idx = self.const_word(folded);
                    self.code[k.pos + 1..k.pos + 3].copy_from_slice(&idx.to_le_bytes());
                    self.last_const = None;
                    return Ok(());
                }
            }
        }
        // LoadCtxFix peephole: casting a just-loaded scalar context component to a
        // fixed/int type reads the per-LED fixed cache with zero soft-float —
        // replace the emitted LoadCtx(+swizzle)+FixFromF with one LoadCtxFix.
        if let (Some(p), Some(frac)) = (self.ctx_prov, to.fixed_frac()) {
            if from == Ty::Float && p.comp != CTX_WHOLE && p.end == self.code.len() {
                self.code.truncate(p.start);
                self.emit(fx_vm_op::LOAD_CTX_FIX);
                self.emit(p.id);
                self.emit(p.comp);
                self.emit(frac as u8);
                self.ctx_prov = None;
                self.emitted_ctxfix = true;
                return Ok(());
            }
        }
        if from.is_scalar() && to.is_scalar() {
            let op = match (from, to) {
                (Ty::Int, Ty::Float) => Some(fx_vm_op::I2F),
                (Ty::Float, Ty::Int) => Some(fx_vm_op::F2I),
                (Ty::Fixed, Ty::Float) => Some(fx_vm_op::FIX2F),
                (Ty::Float, Ty::Fixed) => Some(fx_vm_op::F2FIX),
                (Ty::Int, Ty::Fixed) => Some(fx_vm_op::I2FIX),
                (Ty::Fixed, Ty::Int) => Some(fx_vm_op::FIX2I),
                _ => None,
            };
            if let Some(o) = op {
                self.emit(o);
                return Ok(());
            }
            // Narrow fixed formats (Fixed8/Fixed16) and any other fixed-family
            // pair not covered above: convert between fraction widths by an
            // arithmetic shift, or cross the float boundary via FixToF/FixFromF.
            match (from.fixed_frac(), to.fixed_frac()) {
                (Some(f), Some(t)) => {
                    let sh = t as i32 - f as i32;
                    if sh != 0 {
                        self.emit(fx_vm_op::FIX_RESCALE);
                        self.emit(sh as i8 as u8);
                    }
                    return Ok(());
                }
                (Some(f), None) => {
                    // fixed-family -> float
                    self.emit(fx_vm_op::FIX_TO_F);
                    self.emit(f as u8);
                    return Ok(());
                }
                (None, Some(t)) => {
                    // float -> fixed-family
                    self.emit(fx_vm_op::FIX_FROM_F);
                    self.emit(t as u8);
                    return Ok(());
                }
                (None, None) => {}
            }
        }
        // bool <-> {int,float,fixed*} at the value level (0/1) — allow reading a
        // bool as a number and vice-versa (all are 0/1 words). A bool rides as a
        // 1.0/0.0 float, so narrowing to a fixed format quantizes it via FixFromF.
        if matches!(from, Ty::Bool) && to.is_scalar() {
            match to {
                Ty::Fixed => self.emit(fx_vm_op::F2FIX),
                Ty::Int => self.emit(fx_vm_op::F2I),
                Ty::Fixed8 => self.emit2(fx_vm_op::FIX_FROM_F, 6),
                Ty::Fixed16 => self.emit2(fx_vm_op::FIX_FROM_F, 14),
                _ => {} // Float: nop
            }
            return Ok(());
        }
        self.err(format!("type mismatch: {from:?} vs {to:?}"))
    }

    fn expect_sym(&mut self, ch: char) -> Result<(), Diagnostic> {
        self.eat_sym(ch)
    }
    fn mkdiag(&self, msg: &str) -> Diagnostic {
        let (_, line, col) = &self.lx_toks[self.p.min(self.lx_toks.len() - 1)];
        Diagnostic { line: *line, col: *col, msg: msg.to_string() }
    }

    fn finish(mut self) -> Compiled {
        // FUG-125: optimize the emitted bytecode (constant folding, algebraic
        // simplification, dead-local + dead-code elimination) before we lay out
        // the `.fxb`. The pass repoints the entry offsets and may grow the const
        // pool; it is a semantics-preserving rewrite (guarded by the differential
        // `optimizer_preserves_output` test) so host + wasm stay bit-identical.
        // A driver's poll() rides the header's shade slot (FLAG_DRIVER), so the
        // optimizer repoints it like any entry.
        let is_driver = self.poll_entry != NO_ENTRY;
        if is_driver {
            self.shade_entry = self.poll_entry;
        }
        let mut report = MemoReport { n_state: self.n_state, prep_entry: NO_ENTRY, ..Default::default() };
        if self.optimize {
            let bufs = self.buf_shapes();
            let mut memo_cfg = self.memo.clone();
            if let Some(m) = memo_cfg.as_mut() {
                // CallImport's variance follows its import's class.
                m.import_classes = self.imports.iter().map(|i| i.class).collect();
            }
            let (code, rep) = opt::optimize(
                &self.code,
                &mut self.consts,
                &mut self.update_entry,
                &mut self.shade_entry,
                // A driver's poll() (in the shade slot) runs with no LED and no
                // per-frame shade sweep: the variance pass never applies to it.
                memo_cfg.as_ref().filter(|_| !is_driver).map(|m| (m, bufs.as_slice(), self.n_state)),
            );
            self.code = code;
            if let Some(r) = rep {
                // Hoisted per-frame values live in fresh state slots.
                self.n_state = r.n_state;
                report = r;
            }
        }
        let mut b = Vec::new();
        let mut flags = if self.buffers.is_empty() { 0 } else { FLAG_BUFFERS };
        if self.emitted_ctxfix {
            flags |= FLAG_USES_CTXFIX;
        }
        if self.uses_uv {
            flags |= FLAG_USES_UV;
        }
        if self.uses_room {
            flags |= FLAG_USES_ROOM;
        }
        if is_driver {
            flags |= FLAG_DRIVER;
        }
        if self.has_init {
            flags |= FLAG_INIT;
        }
        let has_memo = report.led_cache_words > 0 || report.prep_entry != NO_ENTRY;
        if has_memo {
            flags |= FLAG_MEMO;
        }
        if !self.shared_state.is_empty() {
            flags |= FLAG_SHARED_STATE;
        }
        b.extend_from_slice(b"FXB1");
        // D-557: the oldest format that describes this effect (1 unless it
        // uses a newer widget kind), so old firmware keeps loading the rest.
        // Format 4 (phase_step) keeps format 3's wide header: formats are linear.
        // Format 5 (phase_sync) likewise.
        let linked = !self.imports.is_empty();
        let wide = self.n_state > u8::MAX as u16
            || self.n_uniform_slots > u8::MAX as u16
            || self.uses_phase_step
            || self.uses_phase_sync
            || linked;
        b.push(if linked {
            FXB_FORMAT_LINK
        } else if self.uses_phase_sync {
            FXB_FORMAT_SYNC
        } else if self.uses_phase_step {
            FXB_FORMAT_PHASE
        } else if wide {
            FXB_FORMAT_WIDE
        } else if is_driver {
            FXB_FORMAT_V1
        } else {
            fxb_format_for(&self.uniforms)
        });
        b.push(flags); // flags
        b.push(self.n_state.min(u8::MAX as u16) as u8);
        b.push(self.n_uniform_slots.min(u8::MAX as u16) as u8);
        // manifest: the uniform-manifest JSON, embedded so the DEVICE knows each
        // uniform's name/slot/width (the VM skips it; get_effect_uniforms echoes
        // it, and native OSC input resolves addresses against it — FUG-121). The
        // web app carries its own copy from the local compile, so this only adds
        // to the on-wire .fxb; slot count still bounds the render path.
        // A driver's manifest is its export table (same name/slot/width keys, so
        // the device resolves it with the same parser as uniforms).
        let manifest: Vec<u8> = if is_driver {
            exports_manifest_json(&self.exports).into_bytes()
        } else {
            manifest_json(&self.uniforms).into_bytes()
        };
        b.extend_from_slice(&(manifest.len() as u16).to_le_bytes());
        b.extend_from_slice(&(self.consts.len() as u16).to_le_bytes());
        b.extend_from_slice(&(self.code.len() as u16).to_le_bytes());
        b.extend_from_slice(&self.update_entry.to_le_bytes());
        b.extend_from_slice(&self.shade_entry.to_le_bytes());
        if wide {
            // Format 3: the full counts follow the fixed header.
            b.extend_from_slice(&self.n_state.to_le_bytes());
            b.extend_from_slice(&self.n_uniform_slots.to_le_bytes());
        }
        if linked {
            // Format 6: ext_len, then the extension block (one IMPORTS TLV).
            let v = imports_value(&self.imports);
            let ext_len = 3 + v.len();
            b.extend_from_slice(&(ext_len as u16).to_le_bytes());
            b.push(EXT_TAG_IMPORTS);
            b.extend_from_slice(&(v.len() as u16).to_le_bytes());
            b.extend_from_slice(&v);
        }
        b.extend_from_slice(&manifest);
        for c in &self.consts {
            b.extend_from_slice(&c.to_le_bytes());
        }
        b.extend_from_slice(&self.code);
        // Optional buffer descriptor table (FLAG_BUFFERS): n_buffers, then
        // n × [kind(u8) elem(u8) comp(u8) w(u16) h(u16)] — mirrors
        // fx_vm::Program::parse.
        if !self.buffers.is_empty() {
            b.push(self.buffers.len() as u8);
            for buf in &self.buffers {
                b.push(buf.kind);
                b.push(buf.elem);
                b.push(buf.comp);
                b.extend_from_slice(&buf.w.to_le_bytes());
                b.extend_from_slice(&buf.h.to_le_bytes());
            }
        }
        // Optional memo trailer (FLAG_MEMO) — mirrors fx_vm::Program::parse:
        // prep_entry(u16), words, n_groups, cumulative group ends.
        if has_memo {
            b.extend_from_slice(&report.prep_entry.to_le_bytes());
            b.push(report.led_cache_words);
            b.push(report.led_cache_groups.len() as u8);
            b.extend_from_slice(&report.led_cache_groups);
        }
        // Optional shared-state footer (FLAG_SHARED_STATE), read from the END of the
        // file (fx_vm::Program::shared_state): (slot, width) × n, then n. At the end
        // so nothing before it moves: firmware that predates it ignores the flag and
        // the trailing bytes, and runs the effect as before (no restore).
        if !self.shared_state.is_empty() {
            for &(slot, w) in &self.shared_state {
                b.push(slot as u8); // < 256: checked at the declaration
                b.push(w);
            }
            b.push(self.shared_state.len() as u8);
        }
        let mut warnings = self.lint.warnings;
        // Unbounded `state` accumulators (lint.rs): a token pass over the source.
        warnings.extend(lint::unbounded_state(&self.lx_toks));
        warnings.extend(self.perf_warnings);
        Compiled {
            fxb: b,
            uniforms: self.uniforms,
            exports: self.exports,
            memo: report,
            warnings,
            symbols: self.dbg_syms,
            imports: self.imports,
        }
    }
}

// -- disassembler -------------------------------------------------------------

/// Disassemble a `.fxb` byte buffer to a human-readable listing: the header
/// summary, the const pool, then the code stream as `offset: MNEMONIC operands`
/// with the `update()`/`shade()` entry points labelled. This is the AUTHORITATIVE
/// disassembler — it reads the exact `.fxb` header (mirrors fx_vm::Program::parse
/// in firmware/fx_vm/src/lib.rs) and the `fx_vm_op` opcode table below, so it can
/// never drift from what the VM executes. Malformed input yields a short error
/// line rather than a panic.
pub fn disassemble(fxb: &[u8]) -> String {
    let mut out = String::new();
    if fxb.len() < 18 {
        return "; error: buffer too short for header\n".into();
    }
    if &fxb[0..4] != b"FXB1" {
        return "; error: bad magic (expected FXB1)\n".into();
    }
    let ver = fxb[4];
    let wide = ver >= FXB_FORMAT_WIDE && fxb.len() >= 22;
    // Format 6: the extension block (IMPORTS) after the wide header.
    let ext: &[u8] = if ver >= FXB_FORMAT_LINK && fxb.len() >= 24 {
        let ext_len = u16::from_le_bytes([fxb[22], fxb[23]]) as usize;
        match fxb.get(24..24 + ext_len) {
            Some(e) => e,
            None => return "; error: extension block exceeds buffer\n".into(),
        }
    } else {
        &[]
    };
    let imports = imports_from_ext(ext);
    let (n_state, n_uniform_slots) = if wide {
        (u16::from_le_bytes([fxb[18], fxb[19]]), u16::from_le_bytes([fxb[20], fxb[21]]))
    } else {
        (fxb[6] as u16, fxb[7] as u16)
    };
    let manifest_len = u16::from_le_bytes([fxb[8], fxb[9]]) as usize;
    let n_consts = u16::from_le_bytes([fxb[10], fxb[11]]) as usize;
    let code_len = u16::from_le_bytes([fxb[12], fxb[13]]) as usize;
    let update_entry = u16::from_le_bytes([fxb[14], fxb[15]]);
    let shade_entry = u16::from_le_bytes([fxb[16], fxb[17]]);

    let _ = writeln!(
        out,
        "; FXB v{ver}  state={n_state}  uniform_slots={n_uniform_slots}  consts={n_consts}  code={code_len}B"
    );
    let _ = writeln!(
        out,
        "; update_entry={}  shade_entry={}",
        entry_label(update_entry),
        entry_label(shade_entry)
    );

    if !imports.is_empty() {
        let _ = writeln!(out, "; imports ({}, hash {:08x}):", imports.len(), imports_hash_of(ext));
        for i in &imports {
            let _ = writeln!(
                out,
                ";   [{}] {} ({}, {}, default {})",
                i.slot,
                i.sym(),
                if i.class == IMPORT_FIXTURE_CONST { "fixture" } else { "led" },
                ["bool", "int", "unit"].get(i.ret as usize).unwrap_or(&"?"),
                i.default_raw()
            );
        }
    }
    let mut o = fxb_header_len(fxb);
    let consts_off = o + manifest_len;
    o = consts_off;
    // Const pool (raw 32-bit words shown as both f32 and i32 — the compiler types
    // every op so the runtime interpretation is unambiguous, but showing both is
    // handy since ints/fixed ride in the same slots).
    if n_consts > 0 && consts_off + n_consts * 4 <= fxb.len() {
        out.push_str("; consts:\n");
        for i in 0..n_consts {
            let b = &fxb[consts_off + i * 4..consts_off + i * 4 + 4];
            let bits = u32::from_le_bytes([b[0], b[1], b[2], b[3]]);
            let f = f32::from_bits(bits);
            let _ = writeln!(out, ";   [{i}] = {f} (i32 {})", bits as i32);
        }
    }
    o += n_consts * 4;
    let code_off = o;
    if code_off + code_len > fxb.len() {
        out.push_str("; error: code section exceeds buffer\n");
        return out;
    }
    let code = &fxb[code_off..code_off + code_len];
    // Memo trailer (FLAG_MEMO): after the optional buffer table.
    let flags = fxb[5];
    let mut t = code_off + code_len;
    if flags & FLAG_BUFFERS != 0 {
        t += 1 + *fxb.get(t).unwrap_or(&0) as usize * 7;
    }
    let mut prep_entry = NO_ENTRY;
    if flags & FLAG_MEMO != 0 && t + 4 <= fxb.len() {
        prep_entry = u16::from_le_bytes([fxb[t], fxb[t + 1]]);
        let _ = writeln!(
            out,
            "; memo: prep_entry={}  led_cache_words={}",
            entry_label(prep_entry),
            fxb[t + 2]
        );
    }

    let mut pc = 0usize;
    while pc < code.len() {
        // Label the entry points as the disassembler reaches them.
        if pc == update_entry as usize && update_entry != NO_ENTRY {
            out.push_str("update:\n");
        }
        if pc == prep_entry as usize && prep_entry != NO_ENTRY {
            out.push_str("prep:\n");
        }
        if pc == shade_entry as usize && shade_entry != NO_ENTRY {
            out.push_str("shade:\n");
        }
        let (mut text, len) = decode_op(code, pc);
        if code[pc] == fx_vm_op::CALL_IMPORT {
            if let Some(i) = imports.get(*code.get(pc + 1).unwrap_or(&255) as usize) {
                let _ = write!(text, " ; {}", i.sym());
            }
        }
        let _ = writeln!(out, "{pc:>5}: {text}");
        if len == 0 {
            break;
        }
        pc += len;
    }
    out
}

/// The `.fxb` header length (the offset of the manifest): 18 before format 3,
/// 22 for formats 3..=5, `24 + ext_len` from format 6 (fx_vm::Program::parse).
pub fn fxb_header_len(fxb: &[u8]) -> usize {
    let ver = fxb.get(4).copied().unwrap_or(0);
    if ver < FXB_FORMAT_WIDE {
        18
    } else if ver < FXB_FORMAT_LINK {
        22
    } else {
        24 + fxb.get(22..24).map_or(0, |b| u16::from_le_bytes([b[0], b[1]]) as usize)
    }
}

/// The IMPORTS value inside an extension block (None when absent/malformed).
fn imports_value_of(ext: &[u8]) -> Option<&[u8]> {
    let mut o = 0;
    while o + 3 <= ext.len() {
        let len = u16::from_le_bytes([ext[o + 1], ext[o + 2]]) as usize;
        let v = ext.get(o + 3..o + 3 + len)?;
        if ext[o] == EXT_TAG_IMPORTS {
            return Some(v);
        }
        o += 3 + len;
    }
    None
}

/// The import hash of an extension block: FNV-1a over the IMPORTS value (1 if
/// that is 0); 0 with no imports. Matches fx_vm's `Program::import_hash`.
fn imports_hash_of(ext: &[u8]) -> u32 {
    match imports_value_of(ext) {
        Some(v) if !imports_from_ext(ext).is_empty() => match fnv1a32(v) {
            0 => 1,
            h => h,
        },
        _ => 0,
    }
}

/// FNV-1a 32 (offset 0x811c9dc5, prime 0x01000193).
pub fn fnv1a32(b: &[u8]) -> u32 {
    let mut h: u32 = 0x811c_9dc5;
    for &x in b {
        h = (h ^ x as u32).wrapping_mul(0x0100_0193);
    }
    h
}

/// Decode an extension block's IMPORTS table (empty when absent/malformed).
pub fn imports_from_ext(ext: &[u8]) -> Vec<ImportInfo> {
    let Some(v) = imports_value_of(ext) else { return Vec::new() };
    let n = *v.first().unwrap_or(&0) as usize;
    let mut out = Vec::new();
    let mut o = 1;
    for slot in 0..n {
        let Some(h) = v.get(o..o + 7) else { return Vec::new() };
        let sl = h[6] as usize;
        let Some(sym) = v.get(o + 7..o + 7 + sl).and_then(|b| std::str::from_utf8(b).ok()) else {
            return Vec::new();
        };
        let (func, path) = sym.split_once(':').unwrap_or((sym, ""));
        out.push(ImportInfo { slot: slot as u8, func: func.into(), path: path.into(), class: h[0], ret: h[1] });
        o += 7 + sl;
    }
    if o != v.len() || n > MAX_IMPORTS {
        return Vec::new();
    }
    out
}

/// A compiled `.fxb`'s imports (empty for a core without any).
pub fn fxb_imports(fxb: &[u8]) -> Vec<ImportInfo> {
    if fxb.len() < 24 || &fxb[0..4] != b"FXB1" || fxb[4] < FXB_FORMAT_LINK {
        return Vec::new();
    }
    let ext_len = u16::from_le_bytes([fxb[22], fxb[23]]) as usize;
    fxb.get(24..24 + ext_len).map(imports_from_ext).unwrap_or_default()
}

/// A compiled `.fxb`'s import hash (0 when it has no imports).
pub fn fxb_import_hash(fxb: &[u8]) -> u32 {
    if fxb.len() < 24 || &fxb[0..4] != b"FXB1" || fxb[4] < FXB_FORMAT_LINK {
        return 0;
    }
    let ext_len = u16::from_le_bytes([fxb[22], fxb[23]]) as usize;
    fxb.get(24..24 + ext_len).map_or(0, imports_hash_of)
}

fn entry_label(e: u16) -> String {
    if e == NO_ENTRY {
        "none".into()
    } else {
        e.to_string()
    }
}

/// Decode one opcode at `pc`. Returns `(rendered text, byte length incl operands)`.
/// A length of 0 signals an unknown opcode (stop). Mirrors the `run` dispatch in
/// firmware/fx_vm/src/lib.rs and the `fx_vm_op` table below.
fn decode_op(code: &[u8], pc: usize) -> (String, usize) {
    use fx_vm_op::*;
    let op = code[pc];
    let b = |k: usize| *code.get(pc + 1 + k).unwrap_or(&0);
    let u16at = |k: usize| u16::from_le_bytes([b(k), b(k + 1)]);
    let i16at = |k: usize| i16::from_le_bytes([b(k), b(k + 1)]);
    // Signed branch targets are resolved to an absolute offset for readability.
    let rel_target = |operand_len: usize| {
        let next = pc + 1 + operand_len;
        next as isize + i16at(0) as isize
    };
    let un_fn = |f: u8| match f {
        0 => "sin", 1 => "cos", 2 => "abs", 3 => "floor", 4 => "ceil", 5 => "fract",
        6 => "sqrt", 7 => "exp", 8 => "log", 9 => "sign", 10 => "tan", _ => "?",
    };
    let bin_fn = |f: u8| match f {
        0 => "min", 1 => "max", 2 => "pow", 3 => "mod", 4 => "step", 5 => "atan2", _ => "?",
    };
    let ctx_name = |id: u8| match id {
        0 => "time", 1 => "dt", 2 => "frame", 3 => "led.pos", 4 => "led.idx",
        5 => "led.count", 6 => "led.seg", 7 => "led.s", 8 => "led.branch",
        9 => "imu.accel", 10 => "imu.gyro", 11 => "led.dist", 12 => "led.uv", 13 => "led.room", 14 => "room.min", 15 => "room.max", _ => "?",
    };
    let cmp_kind = |k: u8| match k {
        0 => "lt", 1 => "le", 2 => "gt", 3 => "ge", 4 => "eq", _ => "ne",
    };
    match op {
        PUSH_CONST => (format!("PUSH_CONST c{}", u16at(0)), 3),
        LOAD_UNIFORM => (format!("LOAD_UNIFORM slot={} n={}", b(0), b(1)), 3),
        LOAD_STATE => (format!("LOAD_STATE slot={} n={}", b(0), b(1)), 3),
        STORE_STATE => (format!("STORE_STATE slot={} n={}", b(0), b(1)), 3),
        LOAD_LOCAL => (format!("LOAD_LOCAL slot={} n={}", b(0), b(1)), 3),
        STORE_LOCAL => (format!("STORE_LOCAL slot={} n={}", b(0), b(1)), 3),
        LOAD_CTX => (format!("LOAD_CTX {}", ctx_name(b(0))), 2),
        ADD => (format!("ADD n={}", b(0)), 2),
        SUB => (format!("SUB n={}", b(0)), 2),
        MUL => (format!("MUL n={}", b(0)), 2),
        DIV => (format!("DIV n={}", b(0)), 2),
        NEG => (format!("NEG n={}", b(0)), 2),
        SCALE => (format!("SCALE n={}", b(0)), 2),
        UN_MATH => (format!("UN_MATH {} n={}", un_fn(b(0)), b(1)), 3),
        BIN_MATH => (format!("BIN_MATH {} n={}", bin_fn(b(0)), b(1)), 3),
        CLAMP => (format!("CLAMP n={}", b(0)), 2),
        MIX => (format!("MIX n={}", b(0)), 2),
        SMOOTHSTEP => (format!("SMOOTHSTEP n={}", b(0)), 2),
        DOT => (format!("DOT n={}", b(0)), 2),
        CROSS => (format!("CROSS n={}", b(0)), 2),
        LENGTH => (format!("LENGTH n={}", b(0)), 2),
        NORMALIZE => (format!("NORMALIZE n={}", b(0)), 2),
        DISTANCE => (format!("DISTANCE n={}", b(0)), 2),
        SWIZZLE => {
            let src_n = b(0);
            let dst_n = b(1) as usize;
            let mut comps = String::new();
            for i in 0..dst_n {
                if i > 0 {
                    comps.push(',');
                }
                let _ = write!(comps, "{}", b(2 + i));
            }
            (format!("SWIZZLE src={src_n} dst={dst_n} [{comps}]"), 3 + dst_n)
        }
        CMP => (format!("CMP {}", cmp_kind(b(0))), 2),
        LOGIC => {
            let k = match b(0) { 0 => "and", 1 => "or", _ => "not" };
            (format!("LOGIC {k}"), 2)
        }
        BR_FALSE => (format!("BR_FALSE -> {}", rel_target(2)), 3),
        JMP => (format!("JMP -> {}", rel_target(2)), 3),
        HASH1 => ("HASH1".into(), 1),
        HASH3 => ("HASH3".into(), 1),
        HSV2RGB => ("HSV2RGB".into(), 1),
        PALETTE => (format!("PALETTE id={}", b(0)), 2),
        _POP => (format!("POP n={}", b(0)), 2),
        RET => (format!("RET n={}", b(0)), 2),
        SWAP => (format!("SWAP a={} b={}", b(0), b(1)), 3),
        ADD_I => ("ADD_I".into(), 1),
        SUB_I => ("SUB_I".into(), 1),
        MUL_I => ("MUL_I".into(), 1),
        DIV_I => ("DIV_I".into(), 1),
        MOD_I => ("MOD_I".into(), 1),
        NEG_I => ("NEG_I".into(), 1),
        CMP_I => (format!("CMP_I {}", cmp_kind(b(0))), 2),
        MUL_FIX => ("MUL_FIX".into(), 1),
        DIV_FIX => ("DIV_FIX".into(), 1),
        I2F => ("I2F".into(), 1),
        F2I => ("F2I".into(), 1),
        FIX2F => ("FIX2F".into(), 1),
        F2FIX => ("F2FIX".into(), 1),
        I2FIX => ("I2FIX".into(), 1),
        FIX2I => ("FIX2I".into(), 1),
        CALL => (format!("CALL -> {}", u16at(0)), 3),
        RET_FN => ("RET_FN".into(), 1),
        LOAD_STATE_IDX => (
            format!("LOAD_STATE_IDX base={} stride={} off={} n={} count={}", b(0), b(1), b(2), b(3), b(4)),
            6,
        ),
        STORE_STATE_IDX => (
            format!("STORE_STATE_IDX base={} stride={} off={} n={} count={}", b(0), b(1), b(2), b(3), b(4)),
            6,
        ),
        LOAD_LOCAL_IDX => (
            format!("LOAD_LOCAL_IDX base={} stride={} off={} n={} count={}", b(0), b(1), b(2), b(3), b(4)),
            6,
        ),
        STORE_LOCAL_IDX => (
            format!("STORE_LOCAL_IDX base={} stride={} off={} n={} count={}", b(0), b(1), b(2), b(3), b(4)),
            6,
        ),
        GRAPH_QUERY => {
            let k = match b(0) {
                0 => "seg_count", 1 => "seg_len", 2 => "seg_node", 3 => "node_deg",
                4 => "node_seg", 5 => "node_side", 6 => "term_count", 7 => "term", _ => "?",
            };
            (format!("GRAPH_QUERY {k}"), 2)
        }
        LOAD_BUF => (format!("LOAD_BUF id={}", b(0)), 2),
        STORE_BUF => (format!("STORE_BUF id={}", b(0)), 2),
        SAMPLE_TEX => (format!("SAMPLE_TEX id={}", b(0)), 2),
        PAINT_TEX => (format!("PAINT_TEX id={}", b(0)), 2),
        FLOOD_FROM => ("FLOOD_FROM".into(), 1),
        MUL_FIX_N => (format!("MUL_FIX_N frac={}", b(0)), 2),
        DIV_FIX_N => (format!("DIV_FIX_N frac={}", b(0)), 2),
        FIX_RESCALE => (format!("FIX_RESCALE shift={}", b(0) as i8), 2),
        FIX_TO_F => (format!("FIX_TO_F frac={}", b(0)), 2),
        FIX_FROM_F => (format!("FIX_FROM_F frac={}", b(0)), 2),
        SIN_FIX => (format!("SIN_FIX frac={}", b(0)), 2),
        COS_FIX => (format!("COS_FIX frac={}", b(0)), 2),
        EXP_FIX => (format!("EXP_FIX frac={}", b(0)), 2),
        ABS_I => ("ABS_I".into(), 1),
        MIN_I => ("MIN_I".into(), 1),
        MAX_I => ("MAX_I".into(), 1),
        CLAMP_I => ("CLAMP_I".into(), 1),
        SIGN_I => (format!("SIGN_I frac={}", b(0)), 2),
        STEP_I => (format!("STEP_I frac={}", b(0)), 2),
        FLOOR_FIX => (format!("FLOOR_FIX frac={}", b(0)), 2),
        CEIL_FIX => (format!("CEIL_FIX frac={}", b(0)), 2),
        FRACT_FIX => (format!("FRACT_FIX frac={}", b(0)), 2),
        MIX_FIX => (format!("MIX_FIX frac={}", b(0)), 2),
        // FUG-122 fixed vector/transcendental/colour/I/O ops.
        SQRT_FIX => (format!("SQRT_FIX frac={}", b(0)), 2),
        SCALE_FIX => (format!("SCALE_FIX frac={} n={}", b(0), b(1)), 3),
        DOT_FIX => (format!("DOT_FIX frac={} n={}", b(0), b(1)), 3),
        LENGTH_FIX => (format!("LENGTH_FIX frac={} n={}", b(0), b(1)), 3),
        DISTANCE_FIX => (format!("DISTANCE_FIX frac={} n={}", b(0), b(1)), 3),
        NORMALIZE_FIX => (format!("NORMALIZE_FIX frac={} n={}", b(0), b(1)), 3),
        CROSS_FIX => (format!("CROSS_FIX frac={}", b(0)), 2),
        SMOOTHSTEP_FIX => (format!("SMOOTHSTEP_FIX frac={} n={}", b(0), b(1)), 3),
        CLAMP_V_FIX => (format!("CLAMP_V_FIX n={}", b(0)), 2),
        MIX_V_FIX => (format!("MIX_V_FIX frac={} n={}", b(0), b(1)), 3),
        HSV2RGB_FIX => (format!("HSV2RGB_FIX frac={}", b(0)), 2),
        PALETTE_FIX => (format!("PALETTE_FIX id={} frac={}", b(0), b(1)), 3),
        ATAN2_FIX => (format!("ATAN2_FIX frac={}", b(0)), 2),
        LOG_FIX => (format!("LOG_FIX frac={}", b(0)), 2),
        TAN_FIX => (format!("TAN_FIX frac={}", b(0)), 2),
        POW_FIX => (format!("POW_FIX frac={}", b(0)), 2),
        HASH_FIX => (format!("HASH_FIX frac={}", b(0)), 2),
        HASH3_FIX => (format!("HASH3_FIX frac={}", b(0)), 2),
        RET_RGB8 => ("RET_RGB8".into(), 1),
        RET_RGB_FIX => (format!("RET_RGB_FIX frac={}", b(0)), 2),
        LOAD_CTX_FIX => (format!("LOAD_CTX_FIX {} comp={} frac={}", ctx_name(b(0)), b(1), b(2)), 4),
        FILL_LOCAL => (format!("FILL_LOCAL slot={} n={}", b(0), b(1)), 3),
        // FUG-125 superinstructions.
        TEE_LOCAL => (format!("TEE_LOCAL slot={} n={}", b(0), b(1)), 3),
        INC_LOCAL_I => (format!("INC_LOCAL_I slot={} c{}", b(0), u16at(1)), 4),
        BR_CMP_I => {
            // op, kind(u8), i16 rel — target is relative to the byte after the rel.
            let next = pc + 4;
            let tgt = next as isize + i16::from_le_bytes([b(1), b(2)]) as isize;
            (format!("BR_CMP_I {} -> {tgt}", cmp_kind(b(0))), 4)
        }
        JIT_CALL => (format!("JIT_CALL block={}", u16at(0)), 3),
        I2C_WRITE => ("I2C_WRITE".into(), 1),
        I2C_READ => (format!("I2C_READ mode=0x{:02x}", b(0)), 2),
        // Per-LED memo bracket (fx_compiler::memo).
        LOAD_LED_CACHE => {
            let next = pc + 5;
            let tgt = next as isize + i16::from_le_bytes([b(2), b(3)]) as isize;
            (format!("LOAD_LED_CACHE slot={} n={} hit-> {tgt}", b(0), b(1)), 5)
        }
        STORE_LED_CACHE => (format!("STORE_LED_CACHE slot={} n={}", b(0), b(1)), 3),
        BIN_TOP => (format!("BIN_TOP {} {}", bin_op_name(b(0)), bin_src_name(b(0) >> 2, u16at(1))), 4),
        PUSH_CONSTS => {
            let n = b(0) as usize;
            let idx: Vec<String> = (0..n).map(|j| format!("c{}", u16at(1 + 2 * j))).collect();
            (format!("PUSH_CONSTS {}", idx.join(" ")), 2 + 2 * n)
        }
        LOAD_CTX_LANES => (format!("LOAD_CTX_LANES {} src={} [{}..+{}]", ctx_name(b(0)), b(1), b(2), b(3)), 5),
        MUL_ADD => (format!("MUL_ADD n={}", b(0)), 2),
        LOAD_UNIFORM_W => (format!("LOAD_UNIFORM_W slot={} n={}", u16at(0), b(2)), 4),
        LOAD_STATE_W => (format!("LOAD_STATE_W slot={} n={}", u16at(0), b(2)), 4),
        STORE_STATE_W => (format!("STORE_STATE_W slot={} n={}", u16at(0), b(2)), 4),
        LOAD_STATE_IDX_W => (
            format!("LOAD_STATE_IDX_W base={} stride={} off={} n={} count={}", u16at(0), b(2), b(3), b(4), b(5)),
            7,
        ),
        STORE_STATE_IDX_W => (
            format!("STORE_STATE_IDX_W base={} stride={} off={} n={} count={}", u16at(0), b(2), b(3), b(4), b(5)),
            7,
        ),
        BIN_PAIR => (
            format!(
                "BIN_PAIR {} {} {}",
                bin_op_name(b(0)),
                bin_src_name(b(0) >> 2, u16at(1)),
                bin_src_name(b(0) >> 4, u16at(3))
            ),
            6,
        ),
        PHASE_STEP => (format!("PHASE_STEP frac={} slot={} hidden={}", b(0), u16at(1), u16at(3)), 6),
        PHASE_SYNC => (format!("PHASE_SYNC frac={} slot={} hidden={} last={}", b(0), u16at(1), u16at(3), u16at(5)), 8),
        CALL_IMPORT => (format!("CALL_IMPORT {}", b(0)), 2),
        other => (format!("?? 0x{other:02x}"), 0),
    }
}

fn bin_op_name(mode: u8) -> &'static str {
    if mode & 0x40 != 0 {
        ["addi", "subi", "muli", "mulfix"][(mode & 3) as usize]
    } else {
        ["add", "sub", "mul", "div"][(mode & 3) as usize]
    }
}

fn bin_src_name(src: u8, i: u16) -> String {
    match src & 3 {
        0 => format!("c{i}"),
        1 => format!("local{i}"),
        2 => format!("state{i}"),
        _ => format!("uniform{i}"),
    }
}

fn default_ui(ty: Ty) -> UiKind {
    match ty {
        Ty::Bool => UiKind::Toggle,
        Ty::Vec3 | Ty::Vec4 => UiKind::Color,
        Ty::Mat3 | Ty::Mat4 => UiKind::Matrix { min: -MAT_DEFAULT_RANGE, max: MAT_DEFAULT_RANGE },
        _ => UiKind::Slider { min: 0.0, max: 1.0, step: native_step(ty) },
    }
}

/// A slider's default step: the uniform type's own resolution. Uniform values
/// travel and persist as f32, so a float slider is continuous (`step` 0, which
/// the app, MIDI router and firmware keypoint blend all treat as "no snap"); an
/// int steps by 1 and a fixed type by its LSB (`2^-frac`).
fn native_step(ty: Ty) -> f32 {
    match ty.fixed_frac() {
        Some(0) => 1.0,
        Some(frac) => 1.0 / (1u32 << frac) as f32,
        None => 0.0,
    }
}

/// Render the uniform manifest as JSON (for the app / editor).
/// A driver's export table as JSON (FUG-107): `[{"name","slot","width","unit"}]`,
/// embedded as the driver `.fxb`'s manifest.
pub fn exports_manifest_json(exports: &[ExportInfo]) -> String {
    let mut s = String::from("[");
    for (i, e) in exports.iter().enumerate() {
        if i > 0 {
            s.push(',');
        }
        let _ = write!(
            s,
            "{{\"name\":\"{}\",\"slot\":{},\"width\":{},\"unit\":{}}}",
            // The driver host publishes an export under its manifest name: a topic export
            // goes out as its topic (osc names allow `/`).
            e.topic.as_deref().unwrap_or(&e.name),
            e.slot,
            e.ty.width(),
            json_str(&e.unit, MAX_UNIFORM_DOC)
        );
    }
    s.push(']');
    s
}

/// `i2c_prefetch(addr, ...)` writes to the pseudo device `I2C_PREFETCH_DEV + addr`
/// (0x81..=0xFF for a 7-bit address): the driver host reads the window in one
/// transaction and answers the poll's reads of it (D-864).
pub const I2C_PREFETCH_DEV: u8 = 0x80;

/// The pseudo I2C address the GPIO driver intrinsics use (gpio_read /
/// gpio_mode): outside the 7-bit range, so the driver host routes it to pins.
pub const GPIO_DEV: u8 = 0x80;

/// The pseudo I2C address of the driver UART (uart_* intrinsics): a half-duplex,
/// 8E2 serial port on one or two GPIOs that the host opens on request. Registers:
/// write 1 = send a byte (the host reads back and checks its echo; 1 on a match),
/// 2 = send `val` UPDI BREAKs, 3 = open at `val` x 1200 baud (0 closes), 4 = TX pin,
/// 5 = RX pin (default: the TX pin, single-wire), 6 = RX timeout in ms (default 20);
/// read 1 = the next received byte (-1 on timeout), 2 = bytes waiting.
pub const UART_DEV: u8 = 0x81;

/// The pseudo I2C address of the driver blob (blob_* intrinsics): a payload uploaded
/// with `driver_blob`, read through a cursor. Registers: read 0 = length (u16),
/// 1 = the byte at the cursor, which then advances (-1 past the end), 2 = the cursor
/// (u16); write 1 = move the cursor to `val` x 64 (a 64-byte page; up to 16 KB).
pub const BLOB_DEV: u8 = 0x82;

/// The pseudo I2C address of `i2c_present(addr)`: read "register" `addr` = 1 when a
/// device ACKs that 7-bit address, 0 when none does. An address probe only, and never a
/// bus error, so a driver can notice a module unplugged (and plugged back) while its
/// exports keep publishing.
pub const PRESENT_DEV: u8 = 0x83;

/// (name, pseudo device, fixed register pushed before the args, int args, I2C_READ mode
/// byte, or None for an I2C_WRITE). See UART_DEV / BLOB_DEV for the registers.
const PSEUDO_DEV_INTRINSICS: &[(&str, u8, Option<u8>, usize, Option<u8>)] = &[
    ("uart_cfg", UART_DEV, None, 2, None),
    ("uart_tx", UART_DEV, Some(1), 1, None),
    ("uart_break", UART_DEV, Some(2), 1, None),
    ("uart_rx", UART_DEV, Some(1), 0, Some(1)),
    ("uart_avail", UART_DEV, Some(2), 0, Some(1)),
    ("blob_len", BLOB_DEV, Some(0), 0, Some(2)),
    ("blob_next", BLOB_DEV, Some(1), 0, Some(1)),
    ("blob_pos", BLOB_DEV, Some(2), 0, Some(2)),
    ("blob_seek", BLOB_DEV, Some(1), 1, None),
    ("i2c_present", PRESENT_DEV, None, 1, Some(1)),
];

pub fn manifest_json(uniforms: &[UniformInfo]) -> String {
    let mut s = String::from("[");
    for (i, u) in uniforms.iter().enumerate() {
        if i > 0 {
            s.push(',');
        }
        let ui = match &u.ui {
            UiKind::Slider { min, max, step } => {
                format!("{{\"kind\":\"slider\",\"min\":{min},\"max\":{max},\"step\":{step}}}")
            }
            UiKind::Color => "{\"kind\":\"color\"}".to_string(),
            UiKind::Toggle => "{\"kind\":\"toggle\"}".to_string(),
            UiKind::Matrix { min, max } => format!("{{\"kind\":\"matrix\",\"min\":{min},\"max\":{max}}}"),
            UiKind::Trigger => "{\"kind\":\"trigger\"}".to_string(),
            UiKind::Vector { min, max, step } => {
                format!("{{\"kind\":\"vector\",\"min\":{min},\"max\":{max},\"step\":{step}}}")
            }
            UiKind::Direction => "{\"kind\":\"direction\"}".to_string(),
            UiKind::Transform2d { min, max } => format!("{{\"kind\":\"transform2d\",\"min\":{min},\"max\":{max}}}"),
            UiKind::Dropdown(o) => {
                let opts: Vec<String> = o.iter().map(|x| format!("\"{x}\"")).collect();
                format!("{{\"kind\":\"dropdown\",\"options\":[{}]}}", opts.join(","))
            }
        };
        let def: Vec<String> = u.default.iter().map(|v| v.to_string()).collect();
        // Explicit range per uniform, even where the UI kind implies it, so an agent
        // can clamp without knowing the UI vocabulary.
        let (min, max) = match &u.ui {
            UiKind::Slider { min, max, .. }
            | UiKind::Matrix { min, max }
            | UiKind::Transform2d { min, max }
            | UiKind::Vector { min, max, .. } => {
                (*min, *max)
            }
            UiKind::Color | UiKind::Toggle => (0.0, 1.0),
            UiKind::Direction => (-1.0, 1.0),
            // A counter: any non-negative count.
            UiKind::Trigger => (0.0, 16_777_216.0),
            UiKind::Dropdown(o) => (0.0, o.len().saturating_sub(1) as f32),
        };
        // The topic sits right after the width, before `ui`/`default`/`doc`: the device's
        // tolerant scanner (osc::for_each_topic) takes the first "topic" key it meets.
        let topic = match &u.topic {
            Some((t, age)) => format!(",\"topic\":\"{t}\"{}", if *age { ",\"topic_age\":1" } else { "" }),
            None => String::new(),
        };
        let _ = write!(
            s,
            "{{\"name\":\"{}\",\"slot\":{},\"width\":{}{topic},\"ui\":{ui},\"default\":[{}],\"min\":{min},\"max\":{max}",
            u.name,
            u.slot,
            u.ty.width(),
            def.join(",")
        );
        // A per-component vector range (`: vec3(-1,-1,0) .. vec3(1,1,2)`): the
        // scalar min/max above are its envelope (older readers clamp to that).
        if let Some((lo, hi)) = &u.comp_range {
            let j = |v: &[f32]| v.iter().map(|x| x.to_string()).collect::<Vec<_>>().join(",");
            let _ = write!(s, ",\"mins\":[{}],\"maxs\":[{}]", j(lo), j(hi));
        }
        if !u.unit.is_empty() {
            let _ = write!(s, ",\"unit\":{}", json_str(&u.unit, MAX_UNIFORM_DOC));
        }
        // Last, so the device's tolerant name/slot scanner never meets it first.
        if !u.doc.is_empty() {
            let _ = write!(s, ",\"doc\":{}", json_str(&u.doc, MAX_UNIFORM_DOC));
        }
        s.push('}');
    }
    s.push(']');
    s
}

/// A JSON string literal of at most `max` bytes of `text` (cut at a char boundary).
fn json_str(text: &str, max: usize) -> String {
    let mut end = text.len().min(max);
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    let mut out = String::from("\"");
    for c in text[..end].chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            c if (c as u32) < 0x20 => {
                let _ = write!(out, "\\u{:04x}", c as u32);
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

// Opcode constants mirroring fx_vm::Op discriminants (kept in sync by the
// fx_vm crate order; a test asserts they match).
// A complete mirror of the fx_vm::Op discriminants. Some (the fixed vector
// reductions) exist in the VM ISA + its tests but the compiler front-end does
// not emit them yet (vectors are float in v1), so allow the unused mirrors.
#[allow(dead_code)]
mod fx_vm_op {
    pub const PUSH_CONST: u8 = 0;
    pub const LOAD_UNIFORM: u8 = 1;
    pub const LOAD_STATE: u8 = 2;
    pub const STORE_STATE: u8 = 3;
    pub const LOAD_LOCAL: u8 = 4;
    pub const STORE_LOCAL: u8 = 5;
    pub const LOAD_CTX: u8 = 6;
    pub const ADD: u8 = 7;
    pub const SUB: u8 = 8;
    pub const MUL: u8 = 9;
    pub const DIV: u8 = 10;
    pub const NEG: u8 = 11;
    pub const SCALE: u8 = 12;
    pub const UN_MATH: u8 = 13;
    pub const BIN_MATH: u8 = 14;
    pub const CLAMP: u8 = 15;
    pub const MIX: u8 = 16;
    pub const SMOOTHSTEP: u8 = 17;
    pub const DOT: u8 = 18;
    pub const CROSS: u8 = 19;
    pub const LENGTH: u8 = 20;
    pub const NORMALIZE: u8 = 21;
    pub const DISTANCE: u8 = 22;
    pub const SWIZZLE: u8 = 23;
    pub const CMP: u8 = 24;
    pub const LOGIC: u8 = 25;
    pub const BR_FALSE: u8 = 26;
    pub const JMP: u8 = 27;
    pub const HASH1: u8 = 28;
    pub const HASH3: u8 = 29;
    pub const HSV2RGB: u8 = 30;
    pub const PALETTE: u8 = 31;
    pub const _POP: u8 = 32;
    pub const RET: u8 = 33;
    pub const SWAP: u8 = 34;
    pub const ADD_I: u8 = 35;
    pub const SUB_I: u8 = 36;
    pub const MUL_I: u8 = 37;
    pub const DIV_I: u8 = 38;
    pub const MOD_I: u8 = 39;
    pub const NEG_I: u8 = 40;
    pub const CMP_I: u8 = 41;
    pub const MUL_FIX: u8 = 42;
    pub const DIV_FIX: u8 = 43;
    pub const I2F: u8 = 44;
    pub const F2I: u8 = 45;
    pub const FIX2F: u8 = 46;
    pub const F2FIX: u8 = 47;
    pub const I2FIX: u8 = 48;
    pub const FIX2I: u8 = 49;
    pub const CALL: u8 = 50;
    pub const RET_FN: u8 = 51;
    pub const LOAD_STATE_IDX: u8 = 52;
    pub const STORE_STATE_IDX: u8 = 53;
    pub const LOAD_LOCAL_IDX: u8 = 54;
    pub const STORE_LOCAL_IDX: u8 = 55;
    pub const GRAPH_QUERY: u8 = 56;
    pub const LOAD_BUF: u8 = 57;
    pub const STORE_BUF: u8 = 58;
    pub const SAMPLE_TEX: u8 = 59;
    pub const PAINT_TEX: u8 = 60;
    pub const FLOOD_FROM: u8 = 61;
    // Reduced-precision fixed-point (FUG-10). Mirror fx_vm::Op ordering.
    pub const MUL_FIX_N: u8 = 62;
    pub const DIV_FIX_N: u8 = 63;
    pub const FIX_RESCALE: u8 = 64;
    pub const FIX_TO_F: u8 = 65;
    pub const FIX_FROM_F: u8 = 66;
    pub const SIN_FIX: u8 = 67;
    pub const COS_FIX: u8 = 68;
    pub const EXP_FIX: u8 = 69;
    // Integer/fixed abs/min/max/clamp (serve int + every fixed format).
    pub const ABS_I: u8 = 70;
    pub const MIN_I: u8 = 71;
    pub const MAX_I: u8 = 72;
    pub const CLAMP_I: u8 = 73;
    // sign/step/floor/ceil/fract/mix with a u8 frac operand (int = frac 0).
    pub const SIGN_I: u8 = 74;
    pub const STEP_I: u8 = 75;
    pub const FLOOR_FIX: u8 = 76;
    pub const CEIL_FIX: u8 = 77;
    pub const FRACT_FIX: u8 = 78;
    pub const MIX_FIX: u8 = 79;
    // FUG-122: fixed/int variants of the vector/transcendental/colour/I/O ops.
    // Mirror fx_vm::Op ordering exactly (80..=100).
    pub const SQRT_FIX: u8 = 80;
    pub const SCALE_FIX: u8 = 81;
    pub const DOT_FIX: u8 = 82;
    pub const LENGTH_FIX: u8 = 83;
    pub const DISTANCE_FIX: u8 = 84;
    pub const NORMALIZE_FIX: u8 = 85;
    pub const CROSS_FIX: u8 = 86;
    pub const SMOOTHSTEP_FIX: u8 = 87;
    pub const CLAMP_V_FIX: u8 = 88;
    pub const MIX_V_FIX: u8 = 89;
    pub const HSV2RGB_FIX: u8 = 90;
    pub const PALETTE_FIX: u8 = 91;
    pub const ATAN2_FIX: u8 = 92;
    pub const LOG_FIX: u8 = 93;
    pub const TAN_FIX: u8 = 94;
    pub const POW_FIX: u8 = 95;
    pub const HASH_FIX: u8 = 96;
    pub const HASH3_FIX: u8 = 97;
    pub const RET_RGB8: u8 = 98;
    pub const RET_RGB_FIX: u8 = 99;
    pub const LOAD_CTX_FIX: u8 = 100;
    pub const FILL_LOCAL: u8 = 101;
    // FUG-125 superinstructions (emitted by the optimizer, mirror fx_vm::Op).
    pub const TEE_LOCAL: u8 = 102;
    pub const INC_LOCAL_I: u8 = 103;
    pub const BR_CMP_I: u8 = 104;
    // FUG-125 on-device JIT dispatch (patched in by the firmware, never emitted by
    // the compiler; here so the disassembler + optimizer op-length agree).
    pub const JIT_CALL: u8 = 105;
    // FUG-107 I2C driver intrinsics (mirror fx_vm::Op::I2cWrite / I2cRead).
    pub const I2C_WRITE: u8 = 106;
    pub const I2C_READ: u8 = 107;
    // Per-LED memoization bracket (emitted by fx_compiler::memo).
    pub const LOAD_LED_CACHE: u8 = 108;
    pub const STORE_LED_CACHE: u8 = 109;
    // fx-perf-study R8 operand-fused float arithmetic (110..=119 reserved).
    pub const BIN_TOP: u8 = 120;
    pub const BIN_PAIR: u8 = 121;
    pub const PUSH_CONSTS: u8 = 122;
    pub const LOAD_CTX_LANES: u8 = 123;
    pub const MUL_ADD: u8 = 124;
    // Wide slots (format 3; fx_vm::FORMAT_WIDE): the narrow forms with a u16
    // slot / base, emitted only for state / uniform slots past 255.
    pub const LOAD_UNIFORM_W: u8 = 125;
    pub const LOAD_STATE_W: u8 = 126;
    pub const STORE_STATE_W: u8 = 127;
    pub const LOAD_STATE_IDX_W: u8 = 128;
    pub const STORE_STATE_IDX_W: u8 = 129;
    // D-678 exact phase accumulator (format 4; fx_vm::FORMAT_PHASE).
    pub const PHASE_STEP: u8 = 130;
    // D-684 shared-clock phase (format 5; fx_vm::FORMAT_SYNC).
    pub const PHASE_SYNC: u8 = 131;
    pub const CALL_IMPORT: u8 = 132;
}

/// `PhaseStep`'s frac operand for a float phase (mirrors fx_vm::PHASE_F32).
const fn fx_vm_phase_f32() -> u8 {
    0
}

/// `.fxb` flags bit: a buffer descriptor table follows `code` (mirrors
/// fx_vm::FLAG_BUFFERS). One byte `n_buffers`, then n × [kind(u8) elem(u8)
/// comp(u8) w(u16) h(u16)] (7 bytes each = fx_vm::BUF_DESC_LEN).
const FLAG_BUFFERS: u8 = 0x01;
/// `.fxb` flags bit (mirrors fx_vm::FLAG_USES_CTXFIX): the program reads the
/// per-LED fixed context cache via LoadCtxFix.
const FLAG_USES_CTXFIX: u8 = 0x02;
/// `.fxb` flags bit (mirrors fx_vm::FLAG_USES_UV): the program reads `led.uv`, so
/// the host must compute the per-LED uv projection.
const FLAG_USES_UV: u8 = 0x04;
/// `.fxb` flags bit (mirrors fx_vm::FLAG_USES_ROOM): the program reads the room
/// frame (`led.room` / `room.min` / `room.max`).
const FLAG_USES_ROOM: u8 = 0x08;
/// Built-ins that are pure maths, allowed in a `state` initial value (D-506):
/// no device, topology, texture, trigger or I2C input.
const CONST_BUILTINS: &[&str] = &[
    "sin", "cos", "tan", "abs", "sign", "floor", "ceil", "fract", "sqrt", "exp", "log", "min", "max",
    "pow", "mod", "step", "atan2", "clamp", "mix", "smoothstep", "dot", "cross", "length", "normalize",
    "distance", "hsv2rgb", "hash", "palette", "palette0", "palette1", "palette2", "transpose", "transform",
];

/// `.fxb` flags bit (mirrors fx_vm::FLAG_INIT): the update() (driver: poll())
/// entry starts with the init guard `LoadState done 1; BrFalse I`, and `I` is
/// `PushConst; StoreState done 1`, followed by the init code a host runs at
/// load ([`Compiler::emit_init_block`]).
const FLAG_INIT: u8 = 0x80;

/// `.fxb` flags bit (mirrors fx_vm::FLAG_DRIVER): a sensor driver whose poll()
/// entry sits in the shade slot and whose manifest is the export table.
const FLAG_DRIVER: u8 = 0x10;
/// `.fxb` flags bit (mirrors fx_vm::FLAG_MEMO): a memo trailer —
/// `prep_entry(u16) words(u8) n_groups(u8) group_end(u8) × n_groups` — follows
/// the buffer table (the variance pass's per-frame prep + per-LED cache).
const FLAG_MEMO: u8 = 0x20;
/// `.fxb` flags bit (mirrors fx_vm::FLAG_SHARED_STATE): a `shared state` footer at the
/// end of the file — `(slot u8, width u8) × n, n u8`.
const FLAG_SHARED_STATE: u8 = 0x40;
mod fx_ctx {
    pub const TIME: u8 = 0;
    pub const DT: u8 = 1;
    pub const FRAME: u8 = 2;
    pub const LED_POS: u8 = 3;
    pub const LED_IDX: u8 = 4;
    pub const LED_COUNT: u8 = 5;
    pub const LED_SEG: u8 = 6;
    pub const LED_S: u8 = 7;
    pub const LED_BRANCH: u8 = 8;
    pub const IMU_ACCEL: u8 = 9;
    pub const IMU_GYRO: u8 = 10;
    pub const LED_DIST: u8 = 11;
    pub const LED_UV: u8 = 12;
    pub const LED_ROOM: u8 = 13;
    pub const ROOM_MIN: u8 = 14;
    pub const ROOM_MAX: u8 = 15;
}
