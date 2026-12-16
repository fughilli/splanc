//! LED groups in the compiler (docs/design/led-groups.md §1, §3.1-3.3, §4,
//! §10.2): the four (five) built-ins, format-6 imports, diagnostics, the memo
//! pass, the reference semantics and the module generator.

use ledmapper_fx_compiler::groups::{
    encode_groups, groups_from_json, resolve, unit_q, validate, GroupDef, GroupFn, Groups,
};
use ledmapper_fx_compiler::link::{group_module, group_module_forced, imports_of, Encoding};
use ledmapper_fx_compiler::{
    compile, compile_opts, disassemble, fnv1a32, fxb_import_hash, fxb_imports, lang::LANG, FXB_FORMAT_LINK,
    IMPORT_FIXTURE_CONST, IMPORT_LED_CONST,
};
use ledmapper_fx_vm::{Module, Program};

fn rad() -> Groups {
    let mut g = Groups { map_id: "rad".into(), groups: Vec::new() };
    for k in 0..6u32 {
        g.groups.push(GroupDef { path: format!("core.face{}", k + 1), ranges: vec![k * 30, 30], color: 0 });
    }
    for k in 0..12u32 {
        g.groups.push(GroupDef { path: format!("tips.tip{}", k + 1), ranges: vec![180 + k * 10, 10], color: 0 });
    }
    g
}

fn gd(path: &str, ranges: &[u32]) -> GroupDef {
    GroupDef { path: path.into(), ranges: ranges.to_vec(), color: 0 }
}

/// The conformance cases (§10.1): name, groups, LED count.
fn cases() -> Vec<(&'static str, Groups, u32)> {
    let mut v = vec![("radiolarian", rad(), 300)];
    // Radiolarian plus an overlapping glow listed after the tips.
    let mut ov = rad();
    ov.groups.push(gd("tips.glow", &[185, 10]));
    v.push(("overlap", ov, 300));
    // Implicit parents only (no group is listed as `a` or `a.b`).
    v.push((
        "implicit",
        Groups { map_id: "i".into(), groups: vec![gd("a.b.c", &[0, 5]), gd("a.b.d", &[10, 2]), gd("a.e", &[3, 4])] },
        20,
    ));
    // An empty group (listed, no LEDs) and a parent with direct members.
    v.push((
        "empty",
        Groups {
            map_id: "e".into(),
            groups: vec![gd("ring", &[0, 4]), gd("ring.none", &[]), gd("ring.half", &[2, 4]), gd("solo", &[])],
        },
        8,
    ));
    // A single-LED group.
    v.push(("single", Groups { map_id: "s".into(), groups: vec![gd("one", &[7, 1]), gd("one.x", &[7, 1])] }, 10));
    // A 2048-LED fragmented group (every third LED) with fragmented children.
    let mut fr = Groups { map_id: "f".into(), groups: Vec::new() };
    for k in 0..8u32 {
        let r: Vec<u32> = (0..2048u32).filter(|i| i % 3 == 0 && (i / 3) % 8 == k).flat_map(|i| [i, 1]).collect();
        fr.groups.push(GroupDef { path: format!("frag.p{k}"), ranges: r, color: 0 });
    }
    v.push(("fragmented", fr, 2048));
    // 4-deep nesting with direct members at every level.
    v.push((
        "deep",
        Groups {
            map_id: "d".into(),
            groups: vec![
                gd("w", &[0, 2]),
                gd("w.x", &[2, 2]),
                gd("w.x.y", &[4, 2]),
                gd("w.x.y.z", &[6, 2]),
                gd("w.x.y.q", &[7, 3]),
                gd("w.k", &[12, 1]),
            ],
        },
        16,
    ));
    v
}

/// Every path a case defines (implicit ones included) plus a missing one.
fn paths(g: &Groups) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for d in &g.groups {
        let s: Vec<&str> = d.path.split('.').collect();
        for l in 1..=s.len() {
            let p = s[..l].join(".");
            if !out.contains(&p) {
                out.push(p);
            }
        }
    }
    out.push("nope".into());
    out
}

const FUNCS: &[&str] = &["in_group", "group_index", "group_count", "group_t", "group_child_t"];

/// A core querying every function for `paths` (≤ 6 paths → ≤ 30 imports).
fn core_for(paths: &[String]) -> Vec<u8> {
    let mut body = String::from("float s = 0.0;\n");
    for p in paths {
        body += &format!(
            "if (in_group(\"{p}\")) {{ s = s + 1.0; }}\ns = s + float(group_index(\"{p}\")) + float(group_count(\"{p}\")) + group_t(\"{p}\") + group_child_t(\"{p}\");\n"
        );
    }
    let src = format!("vec3 shade(Led led) {{\n{body}return vec3(fract(s));\n}}");
    compile(&src).unwrap_or_else(|e| panic!("{e:?}")).fxb
}

#[test]
fn worked_example_reference_values() {
    let r = resolve(&rad(), 300);
    assert_eq!(r.eval(GroupFn::InGroup, "tips", 185), 1);
    assert_eq!(r.eval(GroupFn::Index, "tips", 185), 0);
    assert_eq!(r.eval(GroupFn::Index, "tips", 299), 11);
    assert_eq!(r.eval(GroupFn::Index, "tips", 5), -1);
    assert_eq!(r.eval(GroupFn::Count, "tips", 0), 12);
    assert_eq!(r.eval(GroupFn::Count, "tips.tip1", 0), 0);
    assert_eq!(r.eval(GroupFn::T, "tips.tip3", 200), 0);
    assert_eq!(r.eval(GroupFn::T, "tips.tip3", 209), 65535);
    assert_eq!(r.eval(GroupFn::T, "tips.tip3", 205), 36408);
    assert_eq!(r.eval(GroupFn::ChildT, "tips", 205), 36408);
    assert_eq!(r.eval(GroupFn::ChildT, "tips", 5), 0);
    // Missing: false, -1, 0, 0, 0.
    for (f, d) in
        [(GroupFn::InGroup, 0), (GroupFn::Index, -1), (GroupFn::Count, 0), (GroupFn::T, 0), (GroupFn::ChildT, 0)]
    {
        assert_eq!(r.eval(f, "nope", 185), d);
    }
    // Overlap: tips.glow (185..194) after the tips: tip1 still wins at 186.
    let mut ov = rad();
    ov.groups.push(gd("tips.glow", &[185, 10]));
    let r = resolve(&ov, 300);
    assert_eq!(r.eval(GroupFn::Index, "tips", 186), 0);
    assert_eq!(r.eval(GroupFn::Index, "tips", 192), 1);
    assert_eq!(r.eval(GroupFn::Count, "tips", 0), 13);
    // group_t bounds: |q/65535 - rank/(n-1)| <= 1/131070, monotone, ends exact.
    for n in [2u32, 3, 7, 100, 2048, 32768] {
        let mut prev = -1;
        for rank in 0..n {
            let q = unit_q(rank, n);
            assert!(q >= prev);
            prev = q;
            let err = (q as f64 / 65535.0 - rank as f64 / (n - 1) as f64).abs();
            assert!(err <= 1.0 / 131070.0 + 1e-12, "n {n} rank {rank}");
        }
        assert_eq!((unit_q(0, n), unit_q(n - 1, n)), (0, 65535));
    }
    assert_eq!(unit_q(0, 1), 0);
}

#[test]
fn modules_match_the_reference_for_every_case_and_led() {
    for (name, g, n) in cases() {
        let all = paths(&g);
        let res = resolve(&g, n);
        for chunk in all.chunks(6) {
            let fxb = core_for(chunk);
            let imps = fxb_imports(&fxb);
            let mut outs = Vec::new();
            for enc in [Encoding::Auto, Encoding::Tree, Encoding::Table] {
                let m = group_module_forced(&fxb, Some(&g), n, 0, 1 << 20, enc).unwrap();
                assert_eq!(m.missing.contains(&"nope".to_string()), chunk.contains(&"nope".to_string()), "{name}");
                // Empty when nothing resolves (a chunk of missing paths only).
                let module = (!m.fxm.is_empty())
                    .then(|| Module::parse(&m.fxm).unwrap_or_else(|e| panic!("{name} {enc:?}: {e:?}")));
                let mut vals = Vec::new();
                // A forced tree can outgrow the module's u16 code size (the
                // fragmented case): such a slot is dropped and reads its default.
                if enc != Encoding::Tree {
                    assert!(m.slots.iter().all(|s| s.state != "dropped"), "{name} {enc:?}");
                }
                for imp in &imps {
                    let f = GroupFn::from_name(&imp.func).unwrap();
                    let dropped = m.slots[imp.slot as usize].state == "dropped";
                    for led in 0..n {
                        let got = module.as_ref().and_then(|m| m.eval(imp.slot, led)).unwrap_or(imp.default_raw());
                        let want = if dropped { imp.default_raw() } else { res.eval(f, &imp.path, led) };
                        assert_eq!(got, want, "{name} {enc:?} {} led {led}", imp.sym());
                        vals.push(got);
                    }
                }
                outs.push(vals);
            }
            // tree and table encodings agree LED for LED (where both exist).
            if name != "fragmented" {
                assert_eq!(outs[0], outs[1], "{name}");
            }
            assert_eq!(outs[0], outs[2], "{name}");
        }
    }
}

#[test]
fn group_eval_all_matches_eval() {
    for (name, g, n) in cases() {
        let res = resolve(&g, n);
        for p in paths(&g) {
            for f in FUNCS {
                let f = GroupFn::from_name(f).unwrap();
                let all = res.eval_all(f, &p);
                for led in 0..n {
                    assert_eq!(all[led as usize], res.eval(f, &p, led), "{name} {} {p} {led}", f.name());
                }
            }
        }
    }
}

#[test]
fn format_6_only_with_imports() {
    let plain = compile("vec3 shade(Led led) { return vec3(0.5); }").unwrap();
    assert!(plain.fxb[4] < FXB_FORMAT_LINK);
    assert!(plain.imports.is_empty());
    assert_eq!(fxb_import_hash(&plain.fxb), 0);
    let c = compile("vec3 shade(Led led) { if (in_group(\"tips\")) { return vec3(1.0); } return vec3(0.0); }").unwrap();
    assert_eq!(c.fxb[4], FXB_FORMAT_LINK);
    // The wide counts, ext_len, then exactly one IMPORTS TLV.
    let ext_len = u16::from_le_bytes([c.fxb[22], c.fxb[23]]) as usize;
    let sym = b"in_group:tips";
    assert_eq!(ext_len, 3 + 1 + 7 + sym.len());
    assert_eq!(c.fxb[24], 0x01);
    let mut want = vec![1u8, 0, 0, 0, 0, 0, 0, sym.len() as u8];
    want.extend_from_slice(sym);
    assert_eq!(&c.fxb[27..24 + ext_len], &want[..]);
    let p = Program::parse(&c.fxb).unwrap();
    assert_eq!(p.n_imports(), 1);
    assert_eq!(p.import_hash(), fxb_import_hash(&c.fxb));
    assert_eq!(p.import_hash(), fnv1a32(&want));
    let i = p.import(0).unwrap();
    assert_eq!((i.class, i.ret, i.default, i.sym), (0, 0, 0, &sym[..]));
    // A driver can't use groups.
    let d = compile("export float v;\nvoid poll() { v = float(group_count(\"tips\")); }");
    assert_eq!(d.err().unwrap()[0].msg, "group queries are not available in drivers");
}

/// Corpus effects are byte-identical to before PR-2 (the fx_bench corpus and
/// every language-reference example, optimized and not). Regenerate
/// testdata/corpus_fxb_hashes.txt only for a deliberate bytecode change.
#[test]
fn corpus_bytecode_is_unchanged() {
    let golden = include_str!("testdata/corpus_fxb_hashes.txt");
    let mut checked = 0;
    let mut bad = Vec::new();
    let mut fresh = Vec::new();
    for line in golden.lines() {
        let mut it = line.split(' ');
        let (name, hash, len) = (it.next().unwrap(), it.next().unwrap(), it.next().unwrap());
        let fxb = if let Some(lang) = name.strip_prefix("lang:") {
            let e = LANG.iter().find(|e| e.name == lang).unwrap_or_else(|| panic!("no lang entry {lang}"));
            let src = if e.example.contains("shade(") || e.example.contains("poll(") {
                e.example.to_string()
            } else {
                format!("vec3 shade(Led led) {{\n{}\nreturn vec3(0.0); }}", e.example)
            };
            compile(&src).unwrap().fxb
        } else {
            let (path, tag) = name.split_once('#').unwrap();
            let src = std::fs::read_to_string(path).unwrap_or_else(|e| panic!("{path}: {e}"));
            compile_opts(&src, tag == "O").unwrap().fxb
        };
        let got = format!("{name} {:08x} {}", fnv1a32(&fxb), fxb.len());
        if got != format!("{name} {hash} {len}") {
            bad.push(format!("{line}  ->  {got}"));
        }
        fresh.push(got);
        checked += 1;
    }
    assert!(checked > 200, "{checked}");
    assert!(
        bad.is_empty(),
        "bytecode changed for effects without groups:\n{}\n\n(deliberate? regenerate fx_compiler/tests/testdata/corpus_fxb_hashes.txt:)\n{}",
        bad.join("\n"),
        fresh.join("\n")
    );
}

#[test]
fn diagnostics() {
    let err =
        |src: &str| -> String { compile(src).err().unwrap_or_else(|| panic!("should fail: {src}"))[0].msg.clone() };
    let shade = |e: &str| format!("vec3 shade(Led led) {{ float x = float({e}); return vec3(x); }}");
    // Non-literal / wrong argument count.
    for e in ["in_group(tips)", "in_group()", "in_group(\"a\", \"b\")", "in_group(1.0)"] {
        assert_eq!(err(&shade(e)), "in_group() takes one group name in quotes, e.g. in_group(\"tips\")", "{e}");
    }
    assert_eq!(
        err(&shade("group_t(\"x\" )+ group_index(q)")),
        "group_index() takes one group name in quotes, e.g. group_index(\"tips\")"
    );
    // Bad names.
    for p in ["Tips", "", "a..b", "a.b.c.d.e", "tip-3", ".a", "aaaaaaaaaaaaaaaaaaaaaaaaa"] {
        assert_eq!(
            err(&shade(&format!("group_count(\"{p}\")"))),
            format!("group name '{p}': use 1-4 dot-separated names of a-z, 0-9 and _ (e.g. \"tips.tip3\")")
        );
    }
    // Per-LED queries outside per-LED code.
    for f in ["in_group", "group_index", "group_t", "group_child_t"] {
        for entry in
            ["void update() { float x = float(@(\"tips\")); }", "void init() { float x = float(@(\"tips\")); }"]
        {
            let src = format!("{}\nvec3 shade(Led led) {{ return vec3(0.0); }}", entry.replace('@', f));
            assert_eq!(
                err(&src),
                format!("{f}() reads the current LED: call it in shade() or in a function shade() calls")
            );
        }
    }
    // group_count is fine in update() and init(), not in a state initial value.
    assert!(compile(
        "state float n;\nvoid update() { n = float(group_count(\"tips\")); }\nvec3 shade(Led led) { return vec3(n); }"
    )
    .is_ok());
    assert!(compile(
        "state float n;\nvoid init() { n = float(group_count(\"tips\")); }\nvec3 shade(Led led) { return vec3(n); }"
    )
    .is_ok());
    assert!(err("state int n = group_count(\"tips\");\nvec3 shade(Led led) { return vec3(0.0); }")
        .contains("not a constant function"));
    // Too many distinct queries.
    let mut body = String::new();
    for k in 0..33 {
        body += &format!("if (in_group(\"g{k}\")) {{ return vec3(1.0); }}\n");
    }
    assert_eq!(
        err(&format!("vec3 shade(Led led) {{\n{body}return vec3(0.0);\n}}")),
        "too many group queries (33 > 32): reuse names or combine groups"
    );
    // A driver.
    assert_eq!(
        err("export float v;\nvoid poll() { v = float(in_group(\"tips\")); }"),
        "group queries are not available in drivers"
    );
}

#[test]
fn slots_dedupe_in_order_of_first_use() {
    let c = compile(
        "vec3 shade(Led led) {\n  float a = group_t(\"tips\");\n  if (in_group(\"core\")) { a = a + group_t(\"tips\"); }\n  return vec3(a, float(group_count(\"tips\")), group_t(\"core\"));\n}",
    )
    .unwrap();
    let syms: Vec<String> = c.imports.iter().map(|i| i.sym()).collect();
    assert_eq!(syms, ["group_t:tips", "in_group:core", "group_count:tips", "group_t:core"]);
    assert_eq!(c.imports.iter().map(|i| i.slot).collect::<Vec<_>>(), [0, 1, 2, 3]);
    assert_eq!(c.imports[2].class, IMPORT_FIXTURE_CONST);
    assert_eq!(c.imports[0].class, IMPORT_LED_CONST);
    assert_eq!(imports_of(&c.fxb).unwrap(), c.imports);
    // Two call sites of the same query share a slot.
    let code_calls = c.fxb.windows(2).filter(|w| w == &[132, 0]).count();
    assert!(code_calls >= 1);
}

#[test]
fn disassembly_shows_the_import_table() {
    let c = compile("vec3 shade(Led led) {\n  if (in_group(\"tips\")) { return vec3(group_t(\"tips.tip3\")); }\n  return vec3(0.0);\n}").unwrap();
    let d = disassemble(&c.fxb);
    assert!(d.contains("; imports (2, hash"), "{d}");
    assert!(d.contains(";   [0] in_group:tips (led, bool, default 0)"), "{d}");
    assert!(d.contains(";   [1] group_t:tips.tip3 (led, unit, default 0)"), "{d}");
    assert!(d.contains("CALL_IMPORT 0 ; in_group:tips"), "{d}");
    assert!(d.contains("CALL_IMPORT 1 ; group_t:tips.tip3"), "{d}");
    assert!(d.contains("FXB v6"), "{d}");
}

#[test]
fn memo_caches_led_queries_hoists_counts_and_skips_helpers() {
    // A per-LED expression around a group query is bracketed by the LED cache.
    let c = compile(
        "vec3 shade(Led led) {\n  if (in_group(\"tips\")) { return hsv2rgb(group_t(\"tips\"), 1.0, 1.0); }\n  return vec3(0.0, 0.1, 0.4);\n}",
    )
    .unwrap();
    assert!(c.memo.cached.iter().any(|m| m.expr.contains("CALL_IMPORT")), "cached: {:?}", c.memo.cached);
    // group_count (a per-fixture constant) inside per-LED maths is hoisted.
    let c = compile(
        "vec3 shade(Led led) {\n  float k = sqrt(float(group_count(\"tips\")) + 2.0);\n  return vec3(led.pos.x * k);\n}",
    )
    .unwrap();
    assert!(c.memo.hoisted.iter().any(|m| m.expr.contains("CALL_IMPORT")), "hoisted: {:?}", c.memo.hoisted);
    // In a helper (also reachable from update) nothing is transformed.
    let c = compile(
        "state float s;\nfloat h() { return hsv2rgb(group_t(\"tips\"), 1.0, 1.0).x + float(group_count(\"tips\")); }\nvoid update() { s = h(); }\nvec3 shade(Led led) { return vec3(h() + s); }",
    );
    // (group_t in a helper reachable from update() is a per-LED read there: an error.)
    assert!(c.is_ok() || c.as_ref().err().unwrap()[0].msg.contains("reads the current LED"));
    let c = compile(
        "float h() { return hsv2rgb(group_t(\"tips\"), 1.0, 1.0).x; }\nvec3 shade(Led led) { return vec3(h()); }",
    )
    .unwrap();
    assert!(c.memo.cached.iter().chain(c.memo.hoisted.iter()).all(|m| !m.expr.contains("CALL_IMPORT")), "{:?}", c.memo);
}

#[test]
fn size_cap_drops_the_largest_slot_with_the_warning() {
    let (_, g, n) = cases().into_iter().find(|c| c.0 == "fragmented").unwrap();
    let fxb = compile(
        "vec3 shade(Led led) {\n  if (in_group(\"frag.p1\")) { return vec3(group_t(\"frag\")); }\n  return vec3(float(group_count(\"frag\")));\n}",
    )
    .unwrap()
    .fxb;
    let big = group_module(&fxb, Some(&g), n, 0, 1 << 20).unwrap();
    assert!(big.fxm.len() > 4096, "{}", big.fxm.len());
    let m = group_module(&fxb, Some(&g), n, 0, 4096).unwrap();
    assert!(m.fxm.len() <= 4096 && !m.fxm.is_empty());
    let dropped: Vec<_> = m.slots.iter().filter(|s| s.state == "dropped").map(|s| s.sym.clone()).collect();
    assert_eq!(dropped, ["group_t:frag"]);
    assert_eq!(m.warnings.len(), 1);
    assert_eq!(
        m.warnings[0],
        format!(
            "group 'frag' is too fragmented for group_t() on this fixture (module {} B > 4096 B); it reads as empty there: group fewer, longer LED runs",
            big.fxm.len()
        )
    );
    let module = Module::parse(&m.fxm).unwrap();
    assert_eq!(module.slot(1).unwrap().0, 0xFFFF);
}

#[test]
fn empty_module_when_nothing_resolves() {
    let fxb = compile(
        "vec3 shade(Led led) { if (in_group(\"tips\")) { return vec3(1.0); } return vec3(group_t(\"core\")); }",
    )
    .unwrap()
    .fxb;
    let m = group_module(&fxb, None, 100, 0, 4096).unwrap();
    assert!(m.fxm.is_empty() && m.module_hash == 0);
    assert_eq!(m.missing, ["tips", "core"]);
    let g = Groups { map_id: "x".into(), groups: vec![gd("other", &[0, 3])] };
    let m = group_module(&fxb, Some(&g), 100, 0, 4096).unwrap();
    assert!(m.fxm.is_empty());
    assert!(m.slots.iter().all(|s| s.state == "missing"));
    // A core without imports: nothing to send.
    let plain = compile("vec3 shade(Led led) { return vec3(0.5); }").unwrap().fxb;
    let m = group_module(&plain, Some(&g), 100, 0, 4096).unwrap();
    assert!(m.fxm.is_empty() && m.slots.is_empty());
    assert!(group_module(b"nope", None, 1, 0, 1).is_err());
}

fn hex(b: &[u8]) -> String {
    b.chunks(32).map(|c| c.iter().map(|x| format!("{x:02x}")).collect::<String>()).collect::<Vec<_>>().join("\n") + "\n"
}

/// Format freeze (§10.1 module golden): the core's extension block and the
/// radiolarian module, byte for byte.
#[test]
fn module_golden() {
    let src = include_str!("testdata/groups_core.fx");
    let c = compile(src).unwrap();
    let ext_len = u16::from_le_bytes([c.fxb[22], c.fxb[23]]) as usize;
    let ext = &c.fxb[24..24 + ext_len];
    let m = group_module(&c.fxb, Some(&rad()), 300, 0x1234_abcd, 4096).unwrap();
    let got = format!("# ext\n{}# fxm\n{}", hex(ext), hex(&m.fxm));
    let want = include_str!("testdata/groups_core.golden");
    assert_eq!(got, want, "format drift; if deliberate, update testdata/groups_core.golden to:\n{got}");
}

#[test]
fn groups_json_validation_and_encoding() {
    let g = groups_from_json(
        r#"{"map_id":"m1","groups":[{"path":"tips.tip1","ranges":[10,10],"color":16711680},{"path":"core","ranges":[[0,10],[20,5]]}]}"#,
    )
    .unwrap();
    assert_eq!(g.map_id, "m1");
    assert_eq!(g.groups[0], GroupDef { path: "tips.tip1".into(), ranges: vec![10, 10], color: 0xff0000 });
    assert_eq!(g.groups[1].ranges, vec![0, 10, 20, 5]);
    assert!(validate(&g, 30).is_empty());
    let codes = |g: &Groups, n| validate(g, n).iter().map(|i| i.code).collect::<Vec<_>>();
    assert_eq!(codes(&g, 24), ["out_of_range"]);
    let bad = Groups { map_id: "x".into(), groups: vec![gd("Bad", &[0, 1]), gd("a", &[0, 0]), gd("a", &[1, 1])] };
    assert_eq!(codes(&bad, 10), ["bad_path", "empty_range", "duplicate"]);
    let many = Groups { map_id: "x".into(), groups: (0..129).map(|k| gd(&format!("g{k}"), &[0, 1])).collect() };
    assert_eq!(codes(&many, 10), ["too_many"]);
    let huge = Groups {
        map_id: "x".into(),
        groups: (0..100).map(|k| GroupDef { path: format!("g{k}"), ranges: (0..60).collect(), color: 0 }).collect(),
    };
    assert!(codes(&huge, 100_000).contains(&"too_large"));
    // The canonical encoding of a tiny LedGroups message.
    let t = Groups { map_id: "m".into(), groups: vec![GroupDef { path: "a".into(), ranges: vec![1, 2], color: 3 }] };
    assert_eq!(encode_groups(&t), [0x0a, 1, b'm', 0x12, 9, 0x0a, 1, b'a', 0x12, 2, 1, 2, 0x18, 3]);
    assert!(groups_from_json("{\"groups\":[{\"ranges\":[1]}]}").is_err());
    assert!(groups_from_json("[").is_err());
}
