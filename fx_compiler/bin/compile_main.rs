//! Tiny host-side CLI: compile a GLSL-ish effect source to `.fxb`.
//! `fx_compile <src.fx> [out.fxb]` — writes raw `.fxb` bytes to `out.fxb` if
//! given, else prints the `.fxb` as one lowercase hex line to stdout (handy for
//! piping a precompiled effect into the wss `/wseffect` submit test). Exits
//! non-zero with the diagnostics on a compile error.
//!
//! LED groups (docs/design/led-groups.md §4): `--groups <groups.json> --leds <n>
//! --module-out <out.fxm> [--groups-hash <u32>] [--module-max <bytes>]` also
//! writes the fixture's group module for the compiled core and prints the
//! generator report (JSON) to stderr. `--groups-hash` defaults to 0, the value
//! a player without a stored LedGroups hash links against.

use std::io::{Read, Write};

fn main() {
    let args: Vec<String> = std::env::args().collect();
    // `--disasm <src.fx>` prints the human-readable disassembly (verifies an
    // effect is soft-float-free); handled before the normal source read.
    if args.get(1).map(|s| s == "--disasm").unwrap_or(false) {
        let src2 = std::fs::read_to_string(&args[2]).expect("read source file");
        match ledmapper_fx_compiler::compile(&src2) {
            Ok(c) => {
                print!("{}", ledmapper_fx_compiler::disassemble(&c.fxb));
                print!("{}", memo_summary(&c.memo));
                return;
            }
            Err(diags) => {
                eprintln!("compile error: {diags:?}");
                std::process::exit(1);
            }
        }
    }
    // `--no-opt` disables the bytecode optimizer (FUG-125) — used to produce an
    // optimized/unoptimized A/B of the SAME source for on-device (HITL) cycle
    // comparison against one firmware build. Filtered out of the positional args.
    let optimize = !args.iter().any(|a| a == "--no-opt");
    // `--no-memo` keeps the optimizer but skips the variance pass (per-frame
    // hoisting + per-LED memoization) — the A/B leg for the memo benchmark.
    let memo = !args.iter().any(|a| a == "--no-memo");
    // `--wide` compiles for an fx_wide player (the P4, the host player): 512 state /
    // uniform slots, `.fxb` format 3 past 255. Default: the C6's 128 / 128.
    let wide = args.iter().any(|a| a == "--wide");
    let (args, groups) = take_group_flags(args);
    let args: Vec<String> =
        args.into_iter().filter(|a| a != "--no-opt" && a != "--no-memo" && a != "--wide").collect();
    let src = if args.len() > 1 {
        std::fs::read_to_string(&args[1]).expect("read source file")
    } else {
        let mut s = String::new();
        std::io::stdin().read_to_string(&mut s).expect("read stdin");
        s
    };
    let opts = ledmapper_fx_compiler::CompileOptions {
        optimize,
        memo: memo.then(ledmapper_fx_compiler::MemoConfig::default),
        limits: if wide { ledmapper_fx_compiler::Limits::WIDE } else { ledmapper_fx_compiler::Limits::C6 },
    };
    match ledmapper_fx_compiler::compile_with(&src, &opts) {
        Ok(c) => {
            for w in &c.warnings {
                eprintln!("{}:{}: {}", w.line, w.col, w.msg);
            }
            if let Some(g) = &groups {
                write_group_module(&c.fxb, g);
            }
            if args.len() > 2 {
                std::fs::write(&args[2], &c.fxb).expect("write .fxb");
                eprintln!("wrote {} bytes to {}", c.fxb.len(), args[2]);
            } else {
                let mut hex = String::with_capacity(c.fxb.len() * 2);
                for b in &c.fxb {
                    hex.push_str(&format!("{b:02x}"));
                }
                let mut out = std::io::stdout();
                let _ = writeln!(out, "{hex}");
            }
        }
        Err(diags) => {
            eprintln!("compile error: {diags:?}");
            std::process::exit(1);
        }
    }
}

struct GroupFlags {
    groups: String,
    leds: u32,
    groups_hash: u32,
    module_max: usize,
    module_out: String,
}

/// Pull the `--groups ... --module-out ...` flags (each takes a value) out of
/// the argument list.
fn take_group_flags(args: Vec<String>) -> (Vec<String>, Option<GroupFlags>) {
    let mut rest = Vec::new();
    let mut vals: std::collections::HashMap<String, String> = Default::default();
    let mut it = args.into_iter();
    while let Some(a) = it.next() {
        if matches!(a.as_str(), "--groups" | "--leds" | "--groups-hash" | "--module-max" | "--module-out") {
            let v = it.next().unwrap_or_else(|| die(&format!("{a} needs a value")));
            vals.insert(a, v);
        } else {
            rest.push(a);
        }
    }
    if vals.is_empty() {
        return (rest, None);
    }
    let get = |k: &str| vals.get(k).cloned();
    let num = |k: &str, d: u64| -> u64 {
        get(k).map_or(d, |v| {
            let v = v.trim();
            let r = match v.strip_prefix("0x") {
                Some(h) => u64::from_str_radix(h, 16),
                None => v.parse(),
            };
            r.unwrap_or_else(|_| die(&format!("{k}: not a number: {v}")))
        })
    };
    let flags = GroupFlags {
        groups: get("--groups").unwrap_or_else(|| die("--groups <groups.json> is required with the group flags")),
        leds: num("--leds", u64::MAX).min(u32::MAX as u64) as u32,
        groups_hash: num("--groups-hash", 0) as u32,
        module_max: num("--module-max", 4096) as usize,
        module_out: get("--module-out").unwrap_or_else(|| die("--module-out <out.fxm> is required with --groups")),
    };
    if flags.leds == u32::MAX {
        die("--leds <n> is required with --groups");
    }
    (rest, Some(flags))
}

fn write_group_module(fxb: &[u8], f: &GroupFlags) {
    use ledmapper_fx_compiler::groups::{groups_from_json, issues_json, validate};
    let text = std::fs::read_to_string(&f.groups).unwrap_or_else(|e| die(&format!("{}: {e}", f.groups)));
    let g = groups_from_json(&text).unwrap_or_else(|e| die(&format!("{}: {e}", f.groups)));
    let issues = validate(&g, f.leds);
    if !issues.is_empty() {
        eprintln!("groups: {}", issues_json(&issues));
    }
    let m = ledmapper_fx_compiler::link::group_module(fxb, Some(&g), f.leds, f.groups_hash, f.module_max)
        .unwrap_or_else(|e| die(&e));
    std::fs::write(&f.module_out, &m.fxm).expect("write .fxm");
    eprintln!("wrote {} bytes to {}: {}", m.fxm.len(), f.module_out, m.report_json());
}

fn die(msg: &str) -> ! {
    eprintln!("fx_compile: {msg}");
    std::process::exit(2)
}

/// One-paragraph summary of what the variance pass did (appended to --disasm).
fn memo_summary(r: &ledmapper_fx_compiler::MemoReport) -> String {
    let mut s = String::new();
    if r.hoisted.is_empty() && r.cached.is_empty() {
        return "; memo: nothing hoisted or cached\n".into();
    }
    s.push_str(&format!(
        "; memo: ~{} C6 cycles/LED/frame saved; LED cache {} word(s)/LED (groups {:?}); state {}\n",
        r.cycles_saved_per_led, r.led_cache_words, r.led_cache_groups, r.n_state
    ));
    for h in &r.hoisted {
        s.push_str(&format!(";   hoisted -> state[{}..+{}] (~{} cy): {}\n", h.slot, h.words, h.cycles, h.expr));
    }
    for c in &r.cached {
        s.push_str(&format!(";   led-cache word {}..+{} (~{} cy): {}\n", c.slot, c.words, c.cycles, c.expr));
    }
    for c in &r.over_budget {
        s.push_str(&format!(";   over budget (~{} cy): {}\n", c.cycles, c.expr));
    }
    s
}
