//! wasm binding: compile a script live in the browser editor
//! (docs/design/effects-compiler.md). Returns bytecode + the uniform manifest
//! (JSON) + diagnostics (JSON) so the editor can show inline errors, build the
//! uniform panel, and feed the `.fxb` to the preview VM (fx_vm_web).

use ledmapper_fx_compiler::groups::{groups_from_json, issues_json, validate};
use ledmapper_fx_compiler::link::{group_eval, group_module, imports_json};
use ledmapper_fx_compiler::{
    compile, compile_watch, compile_with, disassemble, exports_manifest_json, fxb_imports, manifest_json, symbols_json,
    watches_json, CompileOptions, Compiled, Diagnostic, Limits,
};
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub struct CompileResult {
    ok: bool,
    bytecode: Vec<u8>,
    manifest: String,
    /// Driver export table JSON (FUG-107); "[]" for an effect.
    exports: String,
    /// The FX debugger's symbol table JSON: [{name, kind, func, slot, width}].
    symbols: String,
    diagnostics: String,
    /// Non-fatal warnings (JSON, same shape as diagnostics; "[]" when none): lints
    /// and perf warnings ("warning: perf: ..."), each msg prefixed "warning: ".
    warnings: String,
    /// LED group imports JSON: [{slot, fn, group, class, ret, sym}] ("[]" when none).
    imports: String,
    /// A watch build's watches (JSON, see `watches_json`); "[]" otherwise.
    watches: String,
}

#[wasm_bindgen]
impl CompileResult {
    #[wasm_bindgen(getter)]
    pub fn ok(&self) -> bool {
        self.ok
    }
    #[wasm_bindgen(getter)]
    pub fn bytecode(&self) -> Vec<u8> {
        self.bytecode.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn manifest(&self) -> String {
        self.manifest.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn exports(&self) -> String {
        self.exports.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn symbols(&self) -> String {
        self.symbols.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn diagnostics(&self) -> String {
        self.diagnostics.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn warnings(&self) -> String {
        self.warnings.clone()
    }
    /// The core's LED group imports (JSON `ImportInfo[]`).
    #[wasm_bindgen(getter)]
    pub fn imports(&self) -> String {
        self.imports.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn watches(&self) -> String {
        self.watches.clone()
    }
}

#[wasm_bindgen]
pub fn fx_compile(src: &str) -> CompileResult {
    result(compile(src))
}

/// Like [`fx_compile`] but with the variance pass (per-frame hoisting + per-LED
/// memoization) off — for the calibration micro-benchmarks, which must measure
/// raw opcodes rather than a cache hit.
#[wasm_bindgen]
pub fn fx_compile_no_memo(src: &str) -> CompileResult {
    result(compile_with(src, &CompileOptions { optimize: true, memo: None, ..Default::default() }))
}

/// Like [`fx_compile`] for a target with `state_slots` / `uniform_slots`
/// (the player's welcome.fx_state_slots / fx_uniform_slots; 0 = the C6's 128).
/// More than 255 of either makes a format-3 `.fxb` only such a player loads.
#[wasm_bindgen]
pub fn fx_compile_for(src: &str, state_slots: u32, uniform_slots: u32) -> CompileResult {
    let or_c6 = |n: u32, d: usize| if n == 0 { d } else { n as usize };
    let limits = Limits {
        state_slots: or_c6(state_slots, Limits::C6.state_slots),
        uniform_slots: or_c6(uniform_slots, Limits::C6.uniform_slots),
    };
    result(compile_with(src, &CompileOptions { limits, ..Default::default() }))
}

/// The Watch pane's host build (D-541, host preview only per D-550): `src`
/// instrumented to copy each watched sub-expression's value into hidden
/// state / per-LED buffers, optimizer and variance pass off. `ranges` is flat
/// (start, end) pairs in UTF-16 code units (textarea selection offsets). The
/// `.fxb` is for the watch VM only, never for a device.
#[wasm_bindgen]
pub fn fx_compile_watch(src: &str, ranges: &[u32]) -> CompileResult {
    // UTF-16 offset -> byte offset.
    let mut map = Vec::with_capacity(src.len() + 1);
    for (b, ch) in src.char_indices() {
        for _ in 0..ch.len_utf16() {
            map.push(b);
        }
    }
    map.push(src.len());
    let at = |u: u32| map.get(u as usize).copied().unwrap_or(src.len());
    let pairs: Vec<(usize, usize)> = ranges.chunks_exact(2).map(|p| (at(p[0]), at(p[1]))).collect();
    let w = compile_watch(src, &pairs);
    let mut r = result(w.result);
    r.watches = watches_json(&w.watches);
    r
}

fn result(r: Result<Compiled, Vec<Diagnostic>>) -> CompileResult {
    match r {
        Ok(c) => CompileResult {
            ok: true,
            bytecode: c.fxb,
            manifest: manifest_json(&c.uniforms),
            exports: exports_manifest_json(&c.exports),
            symbols: symbols_json(&c.symbols),
            diagnostics: "[]".into(),
            warnings: diags_json(&c.warnings),
            imports: imports_json(&c.imports),
            watches: "[]".into(),
        },
        Err(ds) => CompileResult {
            ok: false,
            bytecode: vec![],
            manifest: "[]".into(),
            exports: "[]".into(),
            symbols: "[]".into(),
            diagnostics: diags_json(&ds),
            warnings: "[]".into(),
            imports: "[]".into(),
            watches: "[]".into(),
        },
    }
}

fn diags_json(ds: &[Diagnostic]) -> String {
    let items: Vec<String> = ds
        .iter()
        .map(|d| format!("{{\"line\":{},\"col\":{},\"msg\":{}}}", d.line, d.col, json_str(&d.msg)))
        .collect();
    format!("[{}]", items.join(","))
}

/// Disassemble compiled `.fxb` bytecode to a readable op listing (offsets +
/// mnemonics + operands, entry points labelled). Wraps the authoritative
/// `ledmapper_fx_compiler::disassemble` so the editor's disassembly panel can
/// never drift from the VM's opcode table.
#[wasm_bindgen]
pub fn fx_disassemble(fxb: &[u8]) -> String {
    disassemble(fxb)
}

/// The language reference table (fx_compiler/src/lang.rs) as JSON: one
/// `{name, kind, category, scope, sigs, ty, summary, doc, example, related, cost,
/// constant}` per keyword, type, context, built-in and annotation. The editor's
/// lang-spec.ts embeds the same JSON (lang-table.gen.ts); the Docs pane can
/// read it live from the loaded compiler.
#[wasm_bindgen]
pub fn fx_language() -> String {
    ledmapper_fx_compiler::lang::language_json()
}

/// A generated group module (docs/design/led-groups.md §4.3).
#[wasm_bindgen]
pub struct GroupModuleResult {
    ok: bool,
    fxm: Vec<u8>,
    /// JSON: ModuleOut minus fxm ({module_hash, import_hash, fxm_bytes, slots,
    /// missing, warnings}), or {"error": msg}.
    report: String,
}

#[wasm_bindgen]
impl GroupModuleResult {
    #[wasm_bindgen(getter)]
    pub fn ok(&self) -> bool {
        self.ok
    }
    #[wasm_bindgen(getter)]
    pub fn fxm(&self) -> Vec<u8> {
        self.fxm.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn report(&self) -> String {
        self.report.clone()
    }
}

/// Build the group module of `core_fxb` for a fixture's groups (`groups_json`:
/// `{"map_id", "groups": [{"path", "ranges", "color"}]}`; "" or "null" = none)
/// on a map of `led_count` LEDs. `fxm` is empty when nothing resolves.
#[wasm_bindgen]
pub fn fx_group_module(core_fxb: &[u8], groups_json: &str, led_count: u32, groups_hash: u32, max_bytes: u32) -> GroupModuleResult {
    let groups = match groups_json.trim() {
        "" | "null" => None,
        s => match groups_from_json(s) {
            Ok(g) => Some(g),
            Err(e) => return GroupModuleResult { ok: false, fxm: vec![], report: format!("{{\"error\":{}}}", json_str(&e)) },
        },
    };
    match group_module(core_fxb, groups.as_ref(), led_count, groups_hash, max_bytes as usize) {
        Ok(m) => GroupModuleResult { ok: true, report: m.report_json(), fxm: m.fxm },
        Err(e) => GroupModuleResult { ok: false, fxm: vec![], report: format!("{{\"error\":{}}}", json_str(&e)) },
    }
}

/// `func(path)` for every LED (encoded: bool 0/1, int, t as q 0..65535); all
/// zeros for unparsable groups.
#[wasm_bindgen]
pub fn fx_group_eval(groups_json: &str, led_count: u32, func: &str, path: &str) -> Vec<i32> {
    match groups_from_json(groups_json) {
        Ok(g) => group_eval(&g, led_count, func, path),
        Err(_) => vec![0; led_count as usize],
    }
}

/// Validate groups against a map of `led_count` LEDs: JSON `[{path, code, msg}]`.
#[wasm_bindgen]
pub fn fx_groups_check(groups_json: &str, led_count: u32) -> String {
    match groups_from_json(groups_json) {
        Ok(g) => issues_json(&validate(&g, led_count)),
        Err(e) => format!("[{{\"path\":null,\"code\":\"bad_json\",\"msg\":{}}}]", json_str(&e)),
    }
}

/// A compiled core's imports (JSON `ImportInfo[]`, "[]" when none).
#[wasm_bindgen]
pub fn fx_imports(fxb: &[u8]) -> String {
    imports_json(&fxb_imports(fxb))
}

fn json_str(s: &str) -> String {
    let mut out = String::from("\"");
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push(' '),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}
