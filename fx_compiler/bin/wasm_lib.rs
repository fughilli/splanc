//! wasm binding: compile a script live in the browser editor
//! (docs/design/effects-compiler.md). Returns bytecode + the uniform manifest
//! (JSON) + diagnostics (JSON) so the editor can show inline errors, build the
//! uniform panel, and feed the `.fxb` to the preview VM (fx_vm_web).

use ledmapper_fx_compiler::{
    compile, compile_with, disassemble, exports_manifest_json, manifest_json, symbols_json, CompileOptions,
    Compiled, Diagnostic, Limits,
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
        },
        Err(ds) => CompileResult {
            ok: false,
            bytecode: vec![],
            manifest: "[]".into(),
            exports: "[]".into(),
            symbols: "[]".into(),
            diagnostics: diags_json(&ds),
            warnings: "[]".into(),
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
