//! Host side of the P4 real-render digest check (`:esp32p4_player_c6_fxdg`, -DLM_FXDG).
//!
//!     fxdg_replay <console.log> <name>=<file.fxb>...
//!
//! Replays the image's `[fxdg]` log through this crate's per-LED `lm_fx_shade`
//! (the scalar reference) with the exact time / dt / frame / LED count each frame
//! rendered at on the device, and checks every frame's colour digest. Phase 5
//! (the experimental PPA crossfade) is checked against the CPU blend of the same
//! two deck outputs; the log's `ppa=<channels off>/<max>` is the PPA's difference.
//! Exits 1 on any mismatch or a gap in the frame sequence.

use std::collections::HashMap;

use ledmapper_player_ffi::{
    lm_fx_load, lm_fx_set_active, lm_fx_shade, lm_fx_update, lm_fxdg_deck_b, lm_fxdg_map, lm_map_led,
    lm_player_init,
};

fn field<'a>(line: &'a str, key: &str) -> Option<&'a str> {
    line.split_whitespace().find_map(|w| w.strip_prefix(key))
}

fn hex(s: Option<&str>) -> Option<u32> {
    u32::from_str_radix(s?, 16).ok()
}

#[derive(Default)]
struct Phase {
    name: String,
    frames: u32,
    ok: u32,
    cyc: u64,
    leds: u64,
    ppa_off: u64,
    ppa_max: u32,
    lanes: String,
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let log = std::fs::read(&args[0]).expect("log");
    let log = String::from_utf8_lossy(&log);
    let mut fx: HashMap<String, Vec<u8>> = HashMap::new();
    for a in &args[1..] {
        let (n, p) = a.split_once('=').expect("<name>=<file.fxb>");
        fx.insert(n.to_string(), std::fs::read(p).expect("fxb"));
    }
    let mut phases: Vec<Phase> = Vec::new();
    let mut last_f: Option<u32> = None;
    let mut bad = 0u32;
    for raw in log.lines() {
        let Some(at) = raw.find("[fxdg] ") else { continue };
        let line = &raw[at + 7..];
        if let Some(n) = field(line, "map n=").or_else(|| line.strip_prefix("map n=")) {
            let n: u32 = n.trim().parse().expect("map n");
            lm_player_init(n);
            assert_eq!(unsafe { lm_fxdg_map(n) }, n, "host map");
            println!("map n={n}");
        } else if line.starts_with("phase=") {
            let a = field(line, "a=").unwrap();
            let b = field(line, "b=").unwrap();
            let fa = &fx[a];
            unsafe {
                assert!(lm_fxdg_deck_b(std::ptr::null(), 0, 0.0, false));
                assert!(lm_fx_load(fa.as_ptr(), fa.len()), "load {a}");
                lm_fx_set_active(true);
                if b != "-" {
                    let fb = &fx[b];
                    assert!(lm_fxdg_deck_b(fb.as_ptr(), fb.len(), 0.37, false), "deck B {b}");
                }
            }
            phases.push(Phase { name: format!("{a}{}", if b != "-" { format!(" x {b} ({})", field(line, "xf=").unwrap()) } else { String::new() }), ..Default::default() });
            last_f = None;
        } else if line.starts_with("end phase=") {
            if let Some(p) = phases.last_mut() {
                p.lanes = line.split_once(' ').map_or("", |x| x.1).to_string();
            }
        } else if line.starts_with("f=") {
            let (Some(f), Some(t), Some(dt), Some(n), Some(h)) = (
                field(line, "f=").and_then(|v| v.parse::<u32>().ok()),
                hex(field(line, "t=")),
                hex(field(line, "dt=")),
                field(line, "n=").and_then(|v| v.parse::<u32>().ok()),
                hex(field(line, "h=")),
            ) else {
                println!("unparsable (serial corruption?): {raw}");
                bad += 1;
                continue;
            };
            if let Some(l) = last_f {
                if f != l + 1 {
                    println!("gap: frame {l} -> {f}: the rest of this phase can't be replayed");
                    bad += 1;
                }
            }
            last_f = Some(f);
            let p = phases.last_mut().expect("frame before phase");
            unsafe { lm_fx_update(f32::from_bits(t), f32::from_bits(dt), f, n) };
            let mut hh: u32 = 2166136261;
            let mut put = |b: u8| hh = (hh ^ b as u32).wrapping_mul(16777619);
            for i in 0..n {
                let (mut id, mut xyz, mut rgb) = (0u32, [0f32; 3], [0u8; 3]);
                assert!(unsafe { lm_map_led(i, &mut id, xyz.as_mut_ptr()) });
                if unsafe { lm_fx_shade(i, xyz[0], xyz[1], xyz[2], rgb.as_mut_ptr()) } {
                    rgb.iter().for_each(|&b| put(b));
                } else {
                    put(0xee);
                }
            }
            p.frames += 1;
            if hh == h {
                p.ok += 1;
            } else {
                println!("MISMATCH {}: frame {f} device {h:08x} host {hh:08x}", p.name);
                bad += 1;
            }
            p.cyc += field(line, "cyc=").and_then(|v| v.parse::<u64>().ok()).unwrap_or(0);
            p.leds += n as u64;
            if let Some((o, m)) = field(line, "ppa=").and_then(|v| v.split_once('/')) {
                p.ppa_off += o.parse::<u64>().unwrap_or(0);
                p.ppa_max = p.ppa_max.max(m.parse().unwrap_or(0));
            }
        }
    }
    println!("| phase | frames == host | device shade cycles/LED | PPA channels off (max) | lanes |");
    println!("|---|---|---|---|---|");
    for p in &phases {
        let cpl = if p.leds > 0 { p.cyc / p.leds } else { 0 };
        let ppa = if p.name.contains("(ppa)") { format!("{} ({})", p.ppa_off, p.ppa_max) } else { "-".into() };
        if p.frames == 0 {
            println!("no frames logged for {}", p.name);
            bad += 1;
        }
        println!("| {} | {}/{} | {} | {} | {} |", p.name, p.ok, p.frames, cpl, ppa, p.lanes);
    }
    if bad > 0 || phases.is_empty() {
        println!("FAIL ({bad} problems)");
        std::process::exit(1);
    }
    println!("PASS");
}
