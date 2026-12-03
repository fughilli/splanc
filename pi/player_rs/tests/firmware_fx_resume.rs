//! `player_host --engine firmware` resumes its show after a restart or reboot
//! (src/firmware_fx.rs `FxEngine::restore`), as a fixture does after a power
//! cycle: the effect, its committed uniforms and keypoints come back before the
//! first frame, and the first frame rendered is the one that was running.
//!
//! ffi.rs state is process-global (one player per process), so each "boot" is
//! this test binary re-run as a child process (the ignored `child` test, its
//! phase in the environment) over the same state directory. A phase that ends
//! with `std::mem::forget(engine)` exits without the clean-exit flush: what is
//! on disk is only what the player had already written, as after a power cut.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant};

use ledmapper_pb::ledmapper_::v1_ as pb;
use ledmapper_player_rs::artnet_cube::Layout;
use ledmapper_player_rs_firmware_fx::{submit_map_frame, FxEngine, Identity};
use micropb::{MessageDecode, PbDecoder};
use pb::ServerMessage_::Msg as SMsg;

const PHASE: &str = "FX_RESUME_PHASE";
const DIR: &str = "FX_RESUME_DIR";

/// The effect: a committed uniform (red), the effect time (green) and the LED
/// position (blue), so the first frame pins all three.
const SHADER: &str = "uniform float level : 0.0 .. 1.0 = 1.0;\n\
    vec3 shade(Led led) {\n\
      return vec3(level, fract(time * 7.0 + 0.1), fract(led.pos.x * 0.3 + led.pos.y * 0.11 + led.pos.z * 0.05 + 0.02));\n\
    }\n";

// -- frames, hand-encoded as the app sends them ---------------------------------

fn varint(mut v: u64, out: &mut Vec<u8>) {
    while v >= 0x80 {
        out.push(v as u8 | 0x80);
        v >>= 7;
    }
    out.push(v as u8);
}

fn len_field(field: u32, bytes: &[u8], out: &mut Vec<u8>) {
    varint(u64::from((field << 3) | 2), out);
    varint(bytes.len() as u64, out);
    out.extend_from_slice(bytes);
}

fn uint_field(field: u32, v: u64, out: &mut Vec<u8>) {
    varint(u64::from(field << 3), out);
    varint(v, out);
}

fn envelope(arm: u32, body: &[u8]) -> Vec<u8> {
    let mut f = Vec::new();
    len_field(arm, body, &mut f);
    f
}

fn submit_effect(id: &str, fxb: &[u8]) -> Vec<u8> {
    let mut body = Vec::new();
    len_field(1, id.as_bytes(), &mut body);
    len_field(2, fxb, &mut body);
    uint_field(3, 1, &mut body); // activate
    envelope(21, &body)
}

fn chunk(upload_id: u32, seq: u32, last: bool, kind: u32, payload: &[u8]) -> Vec<u8> {
    let mut body = Vec::new();
    uint_field(1, upload_id.into(), &mut body);
    uint_field(2, seq.into(), &mut body);
    uint_field(3, last.into(), &mut body);
    uint_field(4, kind.into(), &mut body);
    len_field(5, payload, &mut body);
    envelope(29, &body)
}

/// set_uniforms{values: [{slot 0, value}], commit?, seq?}.
fn set_level(v: f32, commit: Option<bool>, seq: u32) -> Vec<u8> {
    let mut uv = Vec::new();
    uint_field(1, 0, &mut uv);
    len_field(2, &v.to_le_bytes(), &mut uv);
    let mut body = Vec::new();
    len_field(1, &uv, &mut body);
    if let Some(c) = commit {
        uint_field(2, c.into(), &mut body);
    }
    if seq != 0 {
        uint_field(4, seq.into(), &mut body);
    }
    envelope(23, &body)
}

fn set_brightness(b: f64) -> Vec<u8> {
    let mut body = Vec::new();
    varint((1 << 3) | 1, &mut body);
    body.extend_from_slice(&b.to_le_bytes());
    envelope(31, &body)
}

fn save_keypoint(name: &str) -> Vec<u8> {
    let mut body = Vec::new();
    len_field(2, name.as_bytes(), &mut body);
    envelope(40, &body)
}

fn list_keypoints() -> Vec<u8> {
    envelope(42, &[])
}

fn decode(bytes: &[u8]) -> SMsg {
    let mut reply = pb::ServerMessage::default();
    reply.decode(&mut PbDecoder::new(bytes), bytes.len()).expect("reply decodes");
    reply.r#msg.expect("reply has an arm")
}

// -- one boot -------------------------------------------------------------------

/// A 2x2x2 cube (LED i at voxel (i%2, i/2%2, i/4)), seeded at `pitch` m.
fn boot(pitch: f32) -> FxEngine {
    let fx = FxEngine::new(
        8,
        &Identity {
            mac: "02:00:00:00:00:01".into(),
            name: "cube".into(),
            version: "0.0.0-test".into(),
            cert_sha256: String::new(),
            cert_persisted: false,
        },
    )
    .unwrap();
    fx.seed_map(&layout().map_id(pitch), &layout().positions(pitch)).unwrap();
    fx
}

fn layout() -> Layout {
    Layout::parse("10.0.0.9 6454 2,2,2 0,0,0 0:2 X,Y,Z").unwrap()
}

/// The app's own map: the voxels, moved.
fn app_map() -> Vec<u8> {
    let pos: Vec<[f32; 3]> = layout().positions(1.0).iter().map(|p| [p[0] + 0.37, p[1] * 0.5, p[2] + 1.3]).collect();
    submit_map_frame("app-solved-map", &pos)
}

fn ok(fx: &FxEngine, frame: &[u8]) -> SMsg {
    let reply = fx.handle(frame, 1000, 1000).unwrap().expect("a reply");
    match decode(&reply) {
        SMsg::Error(e) => panic!("rejected: {e:?}"),
        m => m,
    }
}

/// Deploy the effect the way the app does past one frame (sharded windows), then
/// a committed level (commit unset = commit, as the device).
fn deploy(fx: &FxEngine) {
    let compiled = ledmapper_fx_compiler::compile(SHADER).expect("shader compiles");
    let frame = submit_effect("resume", &compiled.fxb);
    let windows: Vec<&[u8]> = frame.chunks(frame.len().div_ceil(3)).collect();
    for (i, w) in windows.iter().enumerate() {
        ok(fx, &chunk(7, i as u32, i + 1 == windows.len(), 2, w));
    }
    ok(fx, &set_level(0.5, None, 0));
}

/// The first frame after a boot: the render loop's first tick.
fn first_frame(fx: &FxEngine) -> Vec<[u8; 3]> {
    fx.render(5000, 8).px
}

fn wait_settled(fx: &FxEngine) {
    let t0 = Instant::now();
    while fx.state_settling() {
        assert!(t0.elapsed() < Duration::from_secs(20), "the uniform save never settled");
        std::thread::sleep(Duration::from_millis(20));
    }
}

fn save_px(path: &Path, px: &[[u8; 3]]) {
    std::fs::write(path, px.concat()).unwrap();
}

fn load_px(path: &Path) -> Vec<[u8; 3]> {
    std::fs::read(path).unwrap().chunks(3).map(|c| [c[0], c[1], c[2]]).collect()
}

fn keypoint_names(fx: &FxEngine) -> Vec<String> {
    match ok(fx, &list_keypoints()) {
        SMsg::KeypointList(l) => l.r#keypoints.iter().map(|k| k.r#name.as_str().to_string()).collect(),
        m => panic!("expected keypoint_list, got {m:?}"),
    }
}

/// One boot's script. `dir` holds the state (`dir/fx`) and the frames phases
/// hand each other.
fn phase(name: &str, dir: &Path) {
    let state = dir.join("fx");
    match name {
        // A fresh deploy with no state: what each restored boot must match.
        "reference" | "reference_app_map" | "reference_layout2" => {
            let fx = boot(if name == "reference_layout2" { 2.0 } else { 1.0 });
            if name == "reference_app_map" {
                ok(&fx, &app_map());
            }
            deploy(&fx);
            save_px(&dir.join(format!("{name}.px")), &first_frame(&fx));
        }
        // The first boot: nothing to restore; deploy, tune, dim, preview.
        "deploy" => {
            let fx = boot(1.0);
            fx.restore(state.clone());
            assert_eq!(fx.render(1000, 8).px, vec![[0u8; 3]; 8], "nothing to resume: dark");
            deploy(&fx);
            assert!(matches!(ok(&fx, &save_keypoint("half")), SMsg::KeypointList(_)));
            let running = first_frame(&fx);
            assert_eq!(running, load_px(&dir.join("reference.px")), "the deploy renders like the reference");
            // The output brightness (runtime-only on the device) ...
            ok(&fx, &set_brightness(0.5));
            let dim = fx.render(5033, 8).px;
            assert!(dim.iter().zip(&running).all(|(d, r)| d[0] < r[0] || r[0] == 0), "dimmed: {dim:?}");
            // ... and the uniform's committed value lands on disk once quiet.
            wait_settled(&fx);
            fx.flush_state(); // (only waits for the write already under way)
            assert!(state.join("fx.pb").exists() && state.join("fx_sel.pb").exists());
            // Live previews (commit: false; the second a seq'd live-control update)
            // change the look but are never saved.
            ok(&fx, &set_level(0.1, Some(false), 0));
            assert!(matches!(ok(&fx, &set_level(0.2, Some(false), 9)), SMsg::ControlAck(a) if a.r#seq == 9));
            let preview = fx.render(5066, 8).px;
            assert_ne!(preview[0][0], dim[0][0], "the preview shows");
            std::thread::sleep(Duration::from_millis(1700)); // past the settle time
            assert!(!fx.state_settling(), "an uncommitted uniform queued a save");
            std::mem::forget(fx); // the power goes out
        }
        // The restart: the first frame is the deployed effect at its committed
        // level and full brightness (the device does not keep brightness).
        "resume" => {
            let fx = boot(1.0);
            fx.restore(state.clone());
            assert_eq!(first_frame(&fx), load_px(&dir.join("reference.px")), "the first frame after a restart");
            assert_eq!(keypoint_names(&fx), ["half"], "keypoints survive");
            // The app now submits its own map (replacing the seeded voxels).
            ok(&fx, &app_map());
            fx.flush_state();
            std::mem::forget(fx);
        }
        // Same layout: the app's map is restored over the seeded one.
        "resume_app_map" => {
            let fx = boot(1.0);
            fx.restore(state.clone());
            assert_eq!(first_frame(&fx), load_px(&dir.join("reference_app_map.px")), "the app's map");
            std::mem::forget(fx);
        }
        // A different layout file: its map wins; the stale app map is dropped.
        "resume_layout2" => {
            let fx = boot(2.0);
            fx.restore(state.clone());
            assert_eq!(first_frame(&fx), load_px(&dir.join("reference_layout2.px")), "the new layout's map");
            fx.flush_state();
            assert!(!state.join("map.pb").exists(), "the stale app map is dropped");
            std::mem::forget(fx);
        }
        // Corrupt files: logged and skipped; the player starts (dark: no effect).
        "corrupt" => {
            let fx = boot(1.0);
            fx.restore(state.clone());
            let px = fx.render(5000, 8).px;
            assert_eq!(px, vec![[0u8; 3]; 8], "no effect from a corrupt fx.pb");
            // The player keeps working: a fresh deploy renders and is saved again.
            deploy(&fx);
            assert_eq!(fx.render(5033, 8).px.len(), 8);
            drop(fx); // a clean exit writes the settling save
            assert!(ledmapper_player_rs::state_file::read_verified(&state, "fx.pb", false).is_some());
            assert!(ledmapper_player_rs::state_file::read_verified(&state, "fx_sel.pb", false).is_some());
        }
        other => panic!("unknown phase {other}"),
    }
}

/// A boot in its own process (see the module docs). Not run on its own.
#[test]
#[ignore = "a phase of resume_after_restart, run in its own process"]
fn child() {
    let (Ok(name), Some(dir)) = (std::env::var(PHASE), std::env::var_os(DIR)) else { return };
    phase(&name, Path::new(&dir));
}

fn run(name: &str, dir: &Path) -> String {
    let out = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "child", "--include-ignored", "--nocapture", "--test-threads=1"])
        .env(PHASE, name)
        .env(DIR, dir)
        .output()
        .unwrap();
    let log = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
    assert!(out.status.success(), "phase {name} failed:\n{log}");
    assert!(log.contains("1 passed"), "phase {name} did not run:\n{log}");
    log
}

#[test]
fn resume_after_restart() {
    let base = std::env::var_os("TEST_TMPDIR").map_or_else(std::env::temp_dir, PathBuf::from);
    let dir = base.join(format!("fx_resume_{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();

    run("reference", &dir);
    run("reference_app_map", &dir);
    run("reference_layout2", &dir);
    let px = |n: &str| load_px(&dir.join(format!("{n}.px")));
    assert_ne!(px("reference"), px("reference_app_map"), "the map shows in the frame");
    assert_ne!(px("reference"), px("reference_layout2"), "the layout shows in the frame");
    assert!(px("reference").iter().any(|c| *c != [0; 3]), "the effect lights");

    run("deploy", &dir);
    let log = run("resume", &dir);
    assert!(log.contains("resumed the persisted effect"), "{log}");
    run("resume_app_map", &dir);
    let log = run("resume_layout2", &dir);
    assert!(log.contains("keeping the layout's map"), "{log}");

    // Corrupt the effect (a flipped byte) and the selection (garbage).
    let state = dir.join("fx");
    let mut fx = std::fs::read(state.join("fx.pb")).unwrap();
    let mid = fx.len() / 2;
    fx[mid] ^= 0x5a;
    std::fs::write(state.join("fx.pb"), fx).unwrap();
    std::fs::write(state.join("fx_sel.pb"), b"not a state file").unwrap();
    let log = run("corrupt", &dir);
    assert!(log.contains("ignoring corrupt state file") && log.contains("fx.pb"), "{log}");
    assert!(log.contains("fx_sel.pb"), "{log}");
    let _ = std::fs::remove_dir_all(&dir);
}
