//! Effects must run indefinitely: the unbounded-`state` lint (src/lint.rs). A
//! state update() advances by adding to itself and never wraps or resets grows
//! forever — a float one stalls once `dt * rate` drops below its precision (days
//! of uptime, or one frame with a huge `dt`), a `fixed` one wraps and jumps.

use ledmapper_fx_compiler::compile;

fn warnings(src: &str) -> Vec<(u32, String)> {
    let c = compile(src).unwrap_or_else(|d| panic!("compile error: {d:?}\n{src}"));
    c.warnings.into_iter().map(|w| (w.line, w.msg)).collect()
}

fn assert_warns(src: &str, line: u32, var: &str) {
    let w = warnings(src);
    assert_eq!(w.len(), 1, "want one warning, got {w:#?}\n{src}");
    let (l, msg) = &w[0];
    assert_eq!(*l, line, "{msg}");
    assert!(
        msg.starts_with("warning: ") && !msg.starts_with("warning: perf:"),
        "{msg}"
    );
    assert!(
        msg.contains(&format!("{var}` grows without bound")),
        "{msg}"
    );
    assert!(
        msg.contains(&format!("{var} = fract({var} + dt * rate);")),
        "{msg}"
    );
    assert!(msg.contains("days of uptime"), "{msg}");
    assert!(
        msg.contains("float n = floor(s)"),
        "carried-offset form: {msg}"
    );
}

fn assert_clean(src: &str) {
    let w = warnings(src);
    assert!(w.is_empty(), "want no warnings, got {w:#?}\n{src}");
}

const SHADE: &str = "vec3 shade(Led led) { return vec3(0.5, 0.5, 0.5); }\n";

// -- positive cases -------------------------------------------------------------

#[test]
fn warns_on_the_frozen_sign_pattern() {
    // The effect that froze a sign after days of uptime: `ga = ga + gimbal * dt;`.
    let src = "uniform float gimbal : 0.0 .. 1.0 = 0.15;\nstate float ga;\nvoid update() {\n  ga = ga + gimbal * dt;\n}\nvec3 shade(Led led) { return vec3(0.5 + 0.5 * sin(ga * 6.2832 + led.pos.x)); }\n";
    assert_warns(src, 4, "ga");
}

#[test]
fn warns_on_dt_first_and_rhs_self_last() {
    let src = format!("uniform float speed : 0.0 .. 1.0 = 0.3;\nstate float drift;\nvoid update() {{ drift = drift + dt * speed; }}\n{SHADE}");
    assert_warns(&src, 3, "drift");
    let src = format!("uniform float speed : 0.0 .. 1.0 = 0.3;\nstate float drift;\nvoid update() {{ drift = dt * speed + drift; }}\n{SHADE}");
    assert_warns(&src, 3, "drift");
    let src = format!("uniform float speed : 0.0 .. 1.0 = 0.3;\nstate float drift;\nvoid update() {{ drift = (drift - dt * speed); }}\n{SHADE}");
    assert_warns(&src, 3, "drift");
}

#[test]
fn warns_on_fixed_and_vector_accumulators() {
    let src = format!("uniform float speed : 0.0 .. 1.0 = 0.3;\nstate fixed ph;\nvoid update() {{ ph = ph + fixed(dt * speed); }}\n{SHADE}");
    assert_warns(&src, 3, "ph");
    assert!(
        warnings(&src)[0].1.contains("wraps"),
        "{:?}",
        warnings(&src)
    );
    let src =
        format!("state vec2 off;\nvoid update() {{ off = off + vec2(dt, dt * 2.0); }}\n{SHADE}");
    assert_warns(&src, 2, "off");
}

#[test]
fn warns_in_a_helper_update_calls_and_in_an_unrelated_if() {
    let src = format!("state float t;\nvoid step_it() {{\n  t = t + dt;\n}}\nvoid update() {{ step_it(); }}\n{SHADE}");
    assert_warns(&src, 3, "t");
    // A counter bumped on an event (the guard doesn't read it): still unbounded.
    let src = format!(
        "uniform float imu_tap = 0.0;\nstate float last;\nstate float taps;\nvoid update() {{\n  if (imu_tap != last) {{\n    taps = taps + 1.0;\n    last = imu_tap;\n  }}\n}}\n{SHADE}"
    );
    assert_warns(&src, 6, "taps");
}

#[test]
fn warns_on_an_unbounded_epoch_count() {
    // The phase is reset by its own `if`, but the epoch it counts grows forever.
    let src = format!(
        "state float ph;\nstate float epoch;\nvoid update() {{\n  ph = ph + dt;\n  if (ph >= 1.0) {{ ph = ph - 1.0; epoch = epoch + 1.0; }}\n}}\n{SHADE}"
    );
    assert_warns(&src, 5, "epoch");
}

// -- negative cases (conservative: no false positives) -----------------------------

#[test]
fn wrapped_forms_are_clean() {
    for upd in [
        "x = fract(x + dt * speed);",
        "x = mod(x + dt * speed, 8.0);",
        "x = clamp(x + dt * speed, 0.0, 1.0);",
        "x = min(x + dt * speed, 1.0);",
        "x = max(x - dt * speed, 0.0);",
        "x = smoothstep(0.0, 1.0, x + dt);",
        "x = x + dt * speed; x = x - floor(x);",
        "x = x + dt * speed; x = fract(x);",
        "x = x + dt * speed; if (x >= 1.0) { x = x - 1.0; }",
        "x = x + dt * speed; if (x > 1.0) { x = 0.0; }",
        "if (x < 4.0) { x = x + dt; }",
        "x = mix(x, speed, 0.1);",
        "x = x + (speed - x) * 0.1;",
        "x = x * 0.95 + dt;",
        "x = speed - x;",
        "x = speed * 2.0;",
        "x = dt;",
    ] {
        let src = format!("uniform float speed : 0.0 .. 1.0 = 0.3;\nstate float x;\nvoid update() {{ {upd} }}\n{SHADE}");
        assert_clean(&src);
    }
}

#[test]
fn the_carried_offset_pattern_is_clean() {
    // The fix applied to the frozen sign's effect.
    let src = "uniform float pulse : 0.0 .. 1.0 = 0.2;\nuniform float speed : 0.0 .. 1.0 = 0.3;\nuniform float sp : 0.1 .. 2.0 = 0.5;\nuniform float hueShift : 0.0 .. 1.0 = 0.1;\nuniform float gimbal : 0.0 .. 1.0 = 0.15;\nstate float bp;\nstate float scroll;\nstate float hueOff;\nstate float ga;\nvoid update() {\n  bp = fract(bp + pulse * dt);\n  float s = scroll + speed * dt / sp;\n  float n = floor(s);\n  scroll = s - n;\n  hueOff = fract(hueOff - n * hueShift);\n  ga = fract(ga + gimbal * dt);\n}\nvec3 shade(Led led) { return hsv2rgb(fract(hueOff + scroll + led.s), 0.8, 0.5 + 0.5 * sin(ga * 6.2832 + bp)); }\n";
    assert_clean(src);
}

#[test]
fn init_only_locals_arrays_and_ints_are_not_tracked() {
    // init() runs once; a local accumulator; an int counter; an array.
    assert_clean(&format!(
        "state float x;\nvoid init() {{ x = x + 1.0; }}\n{SHADE}"
    ));
    assert_clean(&format!(
        "state float y;\nvoid update() {{ float a = 0.0; a = a + dt; y = fract(a); }}\n{SHADE}"
    ));
    assert_clean(&format!(
        "state int n;\nvoid update() {{ n = n + 1; }}\n{SHADE}"
    ));
    assert_clean(&format!(
        "state float xs[4];\nvoid update() {{ xs[0] = xs[0] + dt; }}\n{SHADE}"
    ));
}

#[test]
fn a_flood_front_reset_in_update_is_clean() {
    // lang.rs's flood_from example.
    let src = "uniform float speed : 0.1 .. 2.0 = 0.5;\nstate float front;\nvoid update() {\n  front = front + dt * speed;\n  if (front > 1.0) {\n    front = 0.0;\n  }\n}\nvec3 shade(Led led) { return vec3(step(led.dist, front)); }\n";
    assert_clean(src);
}
