//! Source lints: warnings that never stop a program compiling, but that an
//! author (usually an AI agent) should act on. They ride [`crate::Compiled`]'s
//! `warnings` and reach the agent through `compile_effect` / the editor's
//! `set_script` result.
//!
//! **Rate × time phases.** `fract(led.s - time * speed)` with `speed` a uniform
//! looks right in a still preview, but moving the `speed` slider rescales ALL of
//! the elapsed time: the phase jumps by `Δspeed × time`, which after a few
//! minutes of uptime is many whole cycles — the effect stutters erratically
//! while the slider moves. The fix is to integrate the rate once per frame in
//! `update()` (`ph = fract(ph + dt * speed);`), so a slider change only changes
//! how fast the phase advances from where it is.
//!
//! The check is a taint analysis riding the single-pass parser: every
//! expression carries a [`Taint`] — "linear in `time`", "depends on a
//! uniform", and "is time scaled by a uniform" (a *rate product*, with the line
//! it was formed on). Taints flow through arithmetic, swizzles, constructors
//! and variables (`state`/locals, so `z = time * speed;` in update() and `fract(z)`
//! in shade() are connected). A warning fires only when a rate product reaches
//! a *phase sink* — an argument of a wrapping/periodic builtin (`fract`, `sin`,
//! `cos`, `mod`/`%`, `floor`, `hash`, `hsv2rgb`, ...). It is deliberately
//! conservative: `time * 0.5` (a literal), `fract(led.s * pulses - time)` (no
//! product), `sin(time) * amp` (amplitude, not rate: the periodic builtin's
//! bounded output is clean) and `fract(ph + dt * speed)` (`dt`, not `time`) are
//! all silent. One warning per source line that formed the product.

use crate::{Diagnostic, Tok};
use std::collections::{BTreeSet, HashMap};

/// What an expression's value depends on (for the lints only).
#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct Taint {
    /// Linear in `time` (through + - * / unary minus, swizzles, constructors).
    pub time: bool,
    /// The first uniform it depends on (a non-bool uniform, directly or via a
    /// variable assigned from one).
    pub uniform: Option<String>,
    /// `time` scaled by a uniform: where the operator that formed the product
    /// is, and what scaled it.
    pub rate: Option<Rate>,
    /// The variable this value was read from, while it is still just that
    /// variable (a bare `speed` or `k`), for naming it in the message.
    pub leaf: Option<String>,
    /// What kind of input the value depends on ([`DEP_LED`] | [`DEP_FRAME`] |
    /// [`DEP_DYN`]): the Watch pane's Const / Led / Frame / Dynamic class
    /// ([`Taint::variance`]). Unlike the lint fields it survives every
    /// operator and builtin (a comparison or `sin()` still depends on its
    /// inputs).
    pub dep: u8,
}

/// Depends on a per-LED map attribute (led.pos / uv / idx / seg / s / branch).
pub(crate) const DEP_LED: u8 = 1;
/// Depends on a per-frame input (time, dt, frame, uniforms, state, imu, ...).
pub(crate) const DEP_FRAME: u8 = 2;
/// Depends on something that varies per LED and per frame, or is unknown
/// (buffers, textures, led.dist / led.room, re-assigned locals, helper calls).
pub(crate) const DEP_DYN: u8 = 4;

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Rate {
    pub line: u32,
    pub col: u32,
    /// The uniform the scale depends on.
    pub uniform: String,
    /// The operand as written when it was a bare variable (`speed`, or a `k`
    /// computed from it), else the uniform.
    pub operand: String,
}

impl Taint {
    pub fn time() -> Taint {
        Taint {
            time: true,
            dep: DEP_FRAME,
            ..Default::default()
        }
    }
    pub fn uniform(name: &str) -> Taint {
        Taint {
            uniform: Some(name.to_string()),
            dep: DEP_FRAME,
            ..Default::default()
        }
    }
    /// A value with no lint taint that depends on `dep`.
    pub fn dep(dep: u8) -> Taint {
        Taint {
            dep,
            ..Default::default()
        }
    }
    /// The variance class of the value (in per-LED code).
    pub fn variance(&self) -> crate::Variance {
        use crate::Variance::*;
        if self.dep & DEP_DYN != 0 || self.dep & (DEP_LED | DEP_FRAME) == DEP_LED | DEP_FRAME {
            Dynamic
        } else if self.dep & DEP_LED != 0 {
            Led
        } else if self.dep & DEP_FRAME != 0 {
            Frame
        } else {
            Const
        }
    }
    /// This taint, read through the variable `name`.
    pub fn named(mut self, name: &str) -> Taint {
        self.leaf = Some(name.to_string());
        self
    }
    /// Join (the value depends on both).
    pub fn union(mut self, o: Taint) -> Taint {
        self.time |= o.time;
        if self.uniform.is_none() {
            self.uniform = o.uniform;
        }
        if self.rate.is_none() {
            self.rate = o.rate;
        }
        self.leaf = None;
        self.dep |= o.dep;
        self
    }
}

/// Builtins whose argument is treated as a PHASE: periodic or wrapping
/// (fract/mod/sin/...), or quantizing time into epochs (floor/ceil/hash) —
/// where a jump of the argument is a visible jump of the effect.
const PHASE_SINKS: &[&str] = &[
    "fract", "mod", "sin", "cos", "tan", "floor", "ceil", "hash", "hsv2rgb", "palette", "palette0",
    "palette1", "palette2",
];

/// Builtins that keep a value linear-ish in its argument, so `time` stays
/// `time` through them (everything else non-sink keeps uniform/rate taint but
/// drops plain `time`).
const TIME_TRANSPARENT: &[&str] = &["min", "max", "clamp", "mix", "abs"];

/// Lint state for one compile.
#[derive(Default)]
pub(crate) struct Lint {
    /// Taint of the most recently parsed (sub)expression.
    pub taint: Taint,
    /// Per-variable taint (state + locals), by name, as last assigned.
    pub vars: HashMap<String, Taint>,
    /// Taints of the arguments of the builtin call being parsed.
    pub arg_taints: Vec<Taint>,
    pub warnings: Vec<Diagnostic>,
    warned: BTreeSet<u32>,
}

impl Lint {
    /// A binary operator `op` at (line, col) joined `l` and `r`.
    pub fn binop(&mut self, op: &str, l: Taint, r: Taint, line: u32, col: u32) -> Taint {
        let dep = l.dep | r.dep;
        if matches!(op, "<" | ">" | "<=" | ">=" | "==" | "!=" | "&&" | "||") {
            return Taint::dep(dep);
        }
        if op == "%" {
            // `%` wraps like mod(): a phase sink for its left operand.
            self.sink("%", &l);
            return Taint::dep(dep);
        }
        let scale = match op {
            "*" if l.time && r.uniform.is_some() => Some(&r),
            "*" if r.time && l.uniform.is_some() => Some(&l),
            // `time / period`: a period uniform is a rate control too.
            "/" if l.time && r.uniform.is_some() => Some(&r),
            _ => None,
        };
        let rate = scale.map(|s| {
            let uniform = s.uniform.clone().unwrap_or_default();
            Rate {
                line,
                col,
                operand: s.leaf.clone().unwrap_or_else(|| uniform.clone()),
                uniform,
            }
        });
        let mut t = l.union(r);
        if t.rate.is_none() {
            t.rate = rate;
        }
        t
    }

    /// The builtin `name` was called with `self.arg_taints`: returns its taint.
    pub fn builtin(&mut self, name: &str) -> Taint {
        let args = std::mem::take(&mut self.arg_taints);
        let dep = args.iter().fold(0, |d, a| d | a.dep);
        if PHASE_SINKS.contains(&name) {
            for a in &args {
                self.sink(name, a);
            }
            // The bounded output of a periodic/wrapping builtin is a fresh value:
            // `sin(time) * amp` is an amplitude, not a rate.
            return Taint::dep(dep);
        }
        let keep_time = TIME_TRANSPARENT.contains(&name);
        let mut t = args.into_iter().fold(Taint::default(), Taint::union);
        t.time &= keep_time;
        t
    }

    fn sink(&mut self, name: &str, t: &Taint) {
        let Some(Rate {
            line,
            col,
            uniform: u,
            operand: x,
        }) = &t.rate
        else {
            return;
        };
        if !self.warned.insert(*line) {
            return;
        }
        let ph = format!("{x}_phase");
        let used = if name == "%" {
            "`%`".to_string()
        } else {
            format!("{name}()")
        };
        let epoch = if matches!(name, "floor" | "ceil" | "hash") {
            format!(
                " For an epoch (floor/hash of the product), carry the whole cycles into a BOUNDED count \
                 (effects run indefinitely; an ever-growing count stalls after days): \
                 `float s = {ph} + dt * {x}; float n = floor(s); {ph} = s - n; epoch = mod(epoch + n, 1024.0);` \
                 with `state float epoch;`, then `hash(epoch)`."
            )
        } else {
            String::new()
        };
        let what = if x == u {
            format!("the uniform `{u}`")
        } else {
            format!("`{x}` (from the uniform `{u}`)")
        };
        self.warnings.push(Diagnostic {
            line: *line,
            col: *col,
            msg: format!(
                "warning: `time` scaled by {what} is used as a phase (in {used}): moving the `{u}` slider \
                 rescales ALL elapsed time, so the effect jumps (by Δ{x} × time). Integrate the rate in \
                 update() instead — `shared state float {ph};` (shared: a fixture that rejoins a mesh keeps \
                 it in step) and `{ph} = fract({ph} + dt * {x});` — then use \
                 `{ph}` where `time * {x}` was (one phase per rate; keep constant factors inside: \
                 `dt * {x} * 0.5`).{epoch}"
            ),
        });
    }
}

// -- unbounded state accumulators ----------------------------------------------
//
// **Every effect must run indefinitely**: a `state` that update() advances by
// adding to itself (`ga = ga + gimbal * dt;`) and never wraps or resets grows
// forever. An f32 accumulator stalls: once the value passes rate·dt / 2⁻²⁴, the
// per-frame step is below half an ulp and is lost (at 20 fps and 0.15/s that is
// ~131k, i.e. after ~10 days; one bad frame with a huge `dt` gets there at
// once). A `fixed` (Q16.16) one wraps at 32768 and jumps. The fix is a bounded
// form: `x = fract(x + dt * rate);` (a phase used through sin/cos/fract), `mod`
// to a noise lattice's period, or a carried offset when the whole part matters.
//
// The check is a token pass over the source (the single-pass code generator does
// not keep an AST). It is deliberately conservative — it only flags a scalar /
// vector `state` X when
//   - some statement in update() (or a helper update() calls) is exactly
//     `X = X ± e;` or `X = e + X;` at the top level of the right-hand side, with
//     `e` not mentioning X (so `X = X + (t - X) * k` decay and `X = X - floor(X)`
//     are not accumulators), and that statement is not inside an `if` whose
//     condition reads X (`if (X >= 1.0) X = X - 1.0;` is a reset), and
//   - NO other statement in any function but init()/shade() writes X in any
//     other form (`X = fract(...)`, `X = 0.0`, `X = s - n`, `X = X * 0.9`, ...):
//     any such write may be the reset, so the variable is left alone.
// Accumulators hidden behind a local (`float s = X + dt; X = s;` alone) are
// missed; that is the accepted cost of zero false positives.

/// State types the accumulator lint tracks (`int`/`bool` counters, arrays,
/// structs and matrices are left alone).
const ACC_TYPES: &[&str] = &[
    "float", "vec2", "vec3", "vec4", "fixed", "fixed16", "fixed8",
];

/// Type keywords that start a local / parameter declaration (shadowing).
const DECL_TYPES: &[&str] = &[
    "float", "vec2", "vec3", "vec4", "int", "bool", "fixed", "fixed16", "fixed8", "mat3", "mat4",
];

fn is_sym(t: &Tok, c: char) -> bool {
    *t == Tok::Sym(c)
}

fn ident(t: &Tok) -> Option<&str> {
    match t {
        Tok::Ident(s) => Some(s),
        _ => None,
    }
}

/// Index of the bracket matching the opener at `i` (or the last token).
fn matching(toks: &[(Tok, u32, u32)], i: usize) -> usize {
    let (open, close) = match toks[i].0 {
        Tok::Sym('(') => ('(', ')'),
        Tok::Sym('[') => ('[', ']'),
        _ => ('{', '}'),
    };
    let mut depth = 0i32;
    for (j, (t, _, _)) in toks.iter().enumerate().skip(i) {
        if is_sym(t, open) {
            depth += 1;
        } else if is_sym(t, close) {
            depth -= 1;
            if depth == 0 {
                return j;
            }
        }
    }
    toks.len() - 1
}

/// Index one past the end of the statement starting at `i` (within `end`).
fn stmt_end(toks: &[(Tok, u32, u32)], i: usize, end: usize) -> usize {
    if i >= end {
        return end;
    }
    let t = &toks[i].0;
    if is_sym(t, '{') {
        return (matching(toks, i) + 1).min(end);
    }
    if matches!(ident(t), Some("if") | Some("for")) && i + 1 < end && is_sym(&toks[i + 1].0, '(') {
        let body = matching(toks, i + 1) + 1;
        let mut e = stmt_end(toks, body, end);
        if ident(t) == Some("if") && e < end && ident(&toks[e].0) == Some("else") {
            e = stmt_end(toks, e + 1, end);
        }
        return e;
    }
    let mut depth = 0i32;
    for (j, (t, _, _)) in toks.iter().enumerate().take(end).skip(i) {
        match t {
            Tok::Sym('(') | Tok::Sym('[') | Tok::Sym('{') => depth += 1,
            Tok::Sym(')') | Tok::Sym(']') | Tok::Sym('}') => depth -= 1,
            Tok::Sym(';') if depth <= 0 => return j + 1,
            _ => {}
        }
    }
    end
}

/// `if` guards in `toks[start..end]`: (identifiers read by the condition, the
/// guarded token range — the then-branch and any else-branch).
fn if_guards(
    toks: &[(Tok, u32, u32)],
    start: usize,
    end: usize,
) -> Vec<(Vec<String>, usize, usize)> {
    let mut out = Vec::new();
    for i in start..end {
        if ident(&toks[i].0) == Some("if") && i + 1 < end && is_sym(&toks[i + 1].0, '(') {
            let close = matching(toks, i + 1);
            let cond: Vec<String> = toks[i + 2..close]
                .iter()
                .filter_map(|(t, _, _)| ident(t).map(str::to_string))
                .collect();
            out.push((cond, close + 1, stmt_end(toks, i, end)));
        }
    }
    out
}

/// Is the operator token at `k` (a `+`/`-`) binary, given the previous token?
fn binary_at(toks: &[(Tok, u32, u32)], k: usize, start: usize) -> bool {
    k > start
        && matches!(
            toks[k - 1].0,
            Tok::Ident(_) | Tok::Num(..) | Tok::FixNum(..) | Tok::Sym(')') | Tok::Sym(']')
        )
}

/// Whether the right-hand side `toks[a..b]` is an accumulation of `x`: its
/// top-level additive terms include a bare `+x` and no other term mentions `x`.
fn is_accumulation(toks: &[(Tok, u32, u32)], mut a: usize, mut b: usize, x: &str) -> bool {
    // Strip redundant outer parentheses: `x = (x + e);`.
    while b > a + 1 && is_sym(&toks[a].0, '(') && matching(toks, a) == b - 1 {
        a += 1;
        b -= 1;
    }
    // Split into (sign, term range) at depth-0 binary + / -.
    let mut terms: Vec<(bool, usize, usize)> = Vec::new();
    let (mut depth, mut t0, mut neg) = (0i32, a, false);
    for k in a..b {
        match toks[k].0 {
            Tok::Sym('(') | Tok::Sym('[') => depth += 1,
            Tok::Sym(')') | Tok::Sym(']') => depth -= 1,
            Tok::Sym(c @ ('+' | '-')) if depth == 0 && binary_at(toks, k, a) => {
                terms.push((neg, t0, k));
                t0 = k + 1;
                neg = c == '-';
            }
            _ => {}
        }
    }
    terms.push((neg, t0, b));
    if terms.len() < 2 {
        return false;
    }
    let mentions = |s: usize, e: usize| toks[s..e].iter().any(|(t, _, _)| ident(t) == Some(x));
    let selfs: Vec<_> = terms
        .iter()
        .filter(|&&(neg, s, e)| !neg && e == s + 1 && ident(&toks[s].0) == Some(x))
        .collect();
    selfs.len() == 1 && terms.iter().filter(|&&(_, s, e)| mentions(s, e)).count() == 1
}

/// Warnings for `state` accumulators update() grows without bound.
pub(crate) fn unbounded_state(toks: &[(Tok, u32, u32)]) -> Vec<Diagnostic> {
    // Top level: state declarations and function bodies.
    let mut states: Vec<(String, String)> = Vec::new(); // (name, type)
    let mut funcs: Vec<(String, usize, usize)> = Vec::new(); // (name, body `{`, body `}`)
    let mut struct_names: Vec<String> = Vec::new();
    let n = toks.len();
    let mut i = 0;
    while i < n {
        let t = &toks[i].0;
        if is_sym(t, '{') {
            // A struct body or anything else braced at top level.
            i = matching(toks, i) + 1;
            continue;
        }
        if ident(t) == Some("struct") {
            if let Some(name) = toks.get(i + 1).and_then(|t| ident(&t.0)) {
                struct_names.push(name.to_string());
            }
        }
        if ident(t) == Some("state") && i + 3 < n {
            if let (Some(ty), Some(name)) = (ident(&toks[i + 1].0), ident(&toks[i + 2].0)) {
                if ACC_TYPES.contains(&ty) && !is_sym(&toks[i + 3].0, '[') {
                    states.push((name.to_string(), ty.to_string()));
                }
            }
        }
        let decl_kw = i > 0
            && matches!(
                ident(&toks[i - 1].0),
                Some("state" | "uniform" | "export" | "texture" | "buffer")
            );
        if !decl_kw && i + 2 < n && ident(t).is_some() && is_sym(&toks[i + 2].0, '(') {
            if let Some(name) = ident(&toks[i + 1].0) {
                let close = matching(toks, i + 2);
                if close + 1 < n && is_sym(&toks[close + 1].0, '{') {
                    let body_end = matching(toks, close + 1);
                    funcs.push((name.to_string(), i + 2, body_end));
                    i = body_end + 1;
                    continue;
                }
            }
        }
        i += 1;
    }
    if states.is_empty() {
        return Vec::new();
    }
    // Functions update() reaches (itself and the helpers it calls, transitively).
    let mut reach: BTreeSet<String> = BTreeSet::new();
    let mut todo = vec!["update".to_string()];
    while let Some(f) = todo.pop() {
        if !reach.insert(f.clone()) {
            continue;
        }
        for (name, a, b) in &funcs {
            if *name != f {
                continue;
            }
            for k in *a..*b {
                if let Some(callee) = ident(&toks[k].0) {
                    if is_sym(&toks[k + 1].0, '(') && funcs.iter().any(|(g, _, _)| g == callee) {
                        todo.push(callee.to_string());
                    }
                }
            }
        }
    }
    // Classify every write of a tracked state.
    let mut accum: HashMap<&str, (u32, u32)> = HashMap::new();
    let mut bounded: BTreeSet<&str> = BTreeSet::new();
    for (fname, a, b) in &funcs {
        if fname == "init" || fname == "shade" {
            continue;
        }
        let in_update = reach.contains(fname);
        let guards = if_guards(toks, *a, *b);
        // Locals / parameters that shadow a state name in this function.
        let shadowed: BTreeSet<&str> = (*a..*b)
            .filter(|&k| {
                ident(&toks[k].0).is_some_and(|ty| {
                    DECL_TYPES.contains(&ty) || struct_names.iter().any(|s| s == ty)
                })
            })
            .filter_map(|k| ident(&toks[k + 1].0))
            .collect();
        for k in *a + 1..*b {
            let Some(x) = ident(&toks[k].0) else { continue };
            let Some((x, _)) = states.iter().find(|(s, _)| s == x) else {
                continue;
            };
            if shadowed.contains(x.as_str()) || !is_sym(&toks[k + 1].0, '=') {
                continue;
            }
            let at_stmt_start = matches!(
                toks[k - 1].0,
                Tok::Sym('{') | Tok::Sym('}') | Tok::Sym(';') | Tok::Sym(')')
            ) || ident(&toks[k - 1].0) == Some("else");
            if !at_stmt_start {
                continue;
            }
            let end = stmt_end(toks, k, *b).saturating_sub(1); // the `;`
            let guarded = guards
                .iter()
                .any(|(cond, s, e)| *s <= k && k < *e && cond.iter().any(|c| c == x));
            if in_update && !guarded && is_accumulation(toks, k + 2, end, x) {
                accum.entry(x.as_str()).or_insert((toks[k].1, toks[k].2));
            } else if !is_accumulation(toks, k + 2, end, x) || guarded {
                bounded.insert(x.as_str());
            }
        }
    }
    let mut out: Vec<Diagnostic> = Vec::new();
    for (x, ty) in &states {
        let Some(&(line, col)) = accum.get(x.as_str()) else {
            continue;
        };
        if bounded.contains(x.as_str()) {
            continue;
        }
        let fails = if ty.starts_with("fixed") {
            "a `fixed` accumulator wraps (Q16.16 at ±32768) and the effect jumps"
        } else {
            "a float accumulator gets so large that the per-frame step `dt * rate` falls below its \
             precision and the effect stalls (at 20 fps and 0.15/s after ~10 days; one long frame \
             gets there at once)"
        };
        out.push(Diagnostic {
            line,
            col,
            msg: format!(
                "warning: `state {ty} {x}` grows without bound (`{x} = {x} + …` every frame, never \
                 wrapped or reset). Effects must run indefinitely: after days of uptime {fails}. Keep \
                 it bounded — `{x} = fract({x} + dt * rate);` when it is only used through \
                 sin/cos/fract (a phase in turns: `sin({x} * 6.2832)`), `mod({x} + …, period)` for a \
                 noise/lattice offset, or, when its whole part matters, carry the dropped whole cycles \
                 into a bounded offset: `float s = {x} + dt * rate; float n = floor(s); {x} = s - n; \
                 offset = fract(offset + n * step);`."
            ),
        });
    }
    out.sort_by_key(|d| (d.line, d.col));
    out
}
