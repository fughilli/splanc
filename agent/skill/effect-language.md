# The effect language

GLSL-flavoured, compiled to bytecode for a small stack VM. The full reference
is EFFECTS.md in the Splanc repo; this is what you need to write effects.

## Shape of a program

```glsl
uniform float speed : 0.0 .. 4.0 = 1.0;   // knobs (uniforms-and-ui.md)
state fixed phase;                       // persists across frames; written in update()

void update() {                          // optional: once per frame
  phase = fract(phase + fixed(dt * speed));
}

vec3 shade(Led led) {                    // required: once per LED, linear RGB 0..1
  // fixed point end to end: the cheap form on the device (see Performance)
  return hsv2rgb(fract(fixed(led.dist) + phase), fixed(0.9), fixed(1.0));
}
```

- No recursion; every `for` loop needs a compile-time trip count.
- Every invocation has an instruction budget (100k); a `shade` that blows it
  returns black.

## Rate controls: integrate, never `time * speed`

The most common authoring bug. A uniform that sets a RATE (speed, frequency,
drift, spin, rate, period) must not multiply `time` inside a phase:

```glsl
float p = fract(led.s - time * speed);   // WRONG: jumps when `speed` moves
```

`time * speed` is the whole elapsed time rescaled, so moving the slider from
`s0` to `s1` moves the phase by `(s1 - s0) * time` — after ten minutes of uptime
that is dozens of cycles, and the effect stutters wildly while the knob turns.
Integrate the rate once per frame instead; a knob change then only changes how
fast the phase advances from where it is:

```glsl
uniform float speed : 0.0 .. 4.0 = 1.0;   // cycles per second
uniform float spin  : 0.0 .. 2.0 = 0.3;
state float ph;                          // one phase PER rate knob
state float spin_ph;
state float wobble;

void update() {
  ph      = fract(ph + dt * speed);        // fract keeps it in 0..1 (float precision)
  spin_ph = fract(spin_ph + dt * spin * 0.5);   // constant factors go inside
  wobble  = sin(spin_ph * 6.2832);         // oscillator: sin(phase * TAU), once per frame
}

vec3 shade(Led led) {
  float band = fract(led.s - ph);          // scrolling along a strip
  return hsv2rgb(fract(led.dist + ph), 0.9, 0.5 + 0.5 * wobble) * band;
}
```

- `dt` is seconds since the last frame (the device measures it; the preview
  steps it). `fract(phase + dt * rate)` wraps a periodic phase so it never loses
  float precision; use `phase * 6.2832` for float `sin`/`cos` (radians).
- Scrolling NOISE or any non-periodic offset: integrate it wrapped to the
  noise's period, `ox = mod(ox + dt * speed, 8.0);` for an 8-cell lattice (see
  `examples/noise_field.fx`) — never a bare `drift = drift + dt * speed;` (see
  [Run indefinitely](#run-indefinitely-keep-every-state-bounded)).
- Epochs (`floor`/`hash` of a moving phase, a count of whole cycles): carry the
  whole cycles out of the phase into a BOUNDED value, or fold them into a
  bounded offset (`hueOff = fract(hueOff + n * hueShift);`):

  ```glsl
  float s = ph + dt * rate;
  float n = floor(s);
  ph = s - n;
  epoch = mod(epoch + n, 1024.0);   // hash(epoch) still changes every cycle
  ```

- **Exact phases: `phase_step(ph, speed);`** — a statement in `update()` that
  advances a scalar `state float` / `state fixed` phase by `dt * speed` turns and
  wraps it to 0..1 with NO rounding: the speed is rounded once (to 1/65536
  turn/s), then the phase is kept to 32 bits in integer maths. It never drifts,
  however long the effect runs (it is bounded by construction), and on fixtures
  kept in step by `align_time` (where `dt` is the shared clock's exact step)
  every fixture that started the effect together holds the same phase at the
  same moment, at any frame rate. `ph` stays a normal state: read it in
  `shade()`, reset or seed it yourself. Prefer it for every rate knob on players
  that run effect format 4 (`protocol.fxb_format` ≥ 4; older firmware refuses
  the effect with `fxb_too_new` — use `ph = fract(ph + dt * speed);` there).

  ```glsl
  uniform float speed : 0.0 .. 2.0 = 0.25;   // turns per second
  state float ph;
  void update() { phase_step(ph, speed); }
  vec3 shade(Led led) { return hsv2rgb(fract(led.s - ph), 0.9, 1.0); }
  ```

- Fixed point: `state fixed ph;` with `phase_step(ph, speed);`, then
  `sin(fixed16(ph))` is the integer LUT in TURNS (no `* 6.2832`). Don't
  hand-write `ph = fract(ph + fixed(dt) * fixed(speed));`: it truncates every
  frame, and because `dt` takes only a few values the error never averages out
  (turns per day, different at each frame rate).
- A literal rate on `time` (`fract(led.s - time)`, `sin(time * 0.7)`) can't jump
  when a knob moves, but `time` itself loses precision after days (below), so an
  effect meant to run for days takes even constant-rate motion from a state
  phase: `phase_step(ph, 0.7 * 0.159155);` then `sin(ph * 6.2832)`.
- Fixtures kept in step by `align_time` follow the same rule: no raw `time`.
  Use `phase_sync(ph, speed);` (format 5): `phase_step` that also lands a
  fixture joining mid-show exactly in step. See
  [Fixtures in step](#fixtures-in-step-align_time).

`compile_effect` reports this pattern as a `warning:` with the line (`kind:
"correctness"`); treat it like an error. Perf warnings (`kind: "perf"`, msg
`warning: perf: …`) mean the effect runs, but slower than it should — fix those
too (see Performance below).

## Run indefinitely: keep every state bounded

An effect must run for days or months without changing character. Every `state`
value `update()` advances must therefore stay BOUNDED: never `x = x + dt * rate;`
on its own. A float accumulator grows until the per-frame step is below half its
precision and is lost: at 20 fps and a rate of 0.15/s the step (~0.0075) vanishes
once the value passes 2^17 ≈ 131k, i.e. after ~10 days, and a single frame with
a huge `dt` (a clock glitch) gets there at once. The effect freezes. A `fixed`
(Q16.16) accumulator instead wraps at 32768: a visible jump after hours. Raw
`time` (f32 seconds) degrades the same way: its resolution is 1/32 s after ~3
days (judder) and 1/8 s or worse after ~12.

```glsl
bp = fract(bp + pulse * dt);           // a phase used through sin/cos/fract: fract is invisible
ga = fract(ga + gimbal * dt);          // sin(ga * 6.2832): same look, bounded
ox = mod(ox + dt * speed, 8.0);        // a noise offset: wrap to the lattice period
float s = scroll + speed * dt / sp;    // the whole part of scroll picks a hue:
float n = floor(s);
scroll = s - n;                        //   keep the fraction...
hueOff = fract(hueOff - n * hueShift); //   ...and fold the dropped whole cycles into a bounded offset
```

Also bounded: a value reset by its own `if` (`if (front > 1.0) { front = 0.0; }`),
`clamp`/`min`/`max`, and decays (`mix(x, target, k)`, `x * 0.9 + e`).
`compile_effect` warns (`kind: "correctness"`) on a `state` that `update()` only
ever grows (`x = x + …` with no wrap or reset anywhere); fix it like an error.

## Fixtures in step (`align_time`)

Fixtures that must animate as one (a chase across several lamps) share a time
base: `time` counts from the room's shared epoch, and `dt` is the exact step of
that shared clock (a whole number of 2^-16 s ticks). Raw `time` would stay in
step but judders after days like anywhere else, so it is not the answer here
either. Use a state phase, advanced exactly:

```glsl
uniform float speed : 0.0 .. 2.0 = 0.25;   // turns per second
state float ph;
void update() { phase_sync(ph, speed); }
vec3 shade(Led led) { return hsv2rgb(fract(led.s - ph), 0.9, 1.0); }
```

`phase_sync(ph, speed);` adds `dt * speed` with no rounding (exact for any
speed), and whenever the clock did not simply run on since the last frame (the
effect's first frame, a fixture that rebooted and just got the room's time base,
an `align_time` re-align) it sets `ph` to `speed × shared elapsed time` in exact
integer maths. So every fixture running it holds the same phase bit for bit,
whatever its frame rate, and a fixture that joins mid-show (a reboot, a late
power-on, an effect that arrived later) lands exactly in step, an hour or a
month in. It needs effect format 5 (`protocol.fxb_format` ≥ 5). Limits: the
seed knows only the speed NOW, so after a knob moved mid-show a late joiner
lands where a fixture that always ran at the new speed would be (on a mesh,
`shared state float ph;` hands it the gateway's actual phase instead); and a
value you write into `ph` yourself (a reset) is overwritten at the next re-seed.

`phase_step(ph, speed);` (format 4) is the same integrator without the re-seed:
fixtures agree only if they start it on the same frame (switch them together
with `set_effect` or `crossfade_to`, which switch several players on one frame,
or redeploy to the group after one restarts; a `deploy_effect` activates on
arrival, so phases start apart by the arrival skew). Prefer it for a phase you
reset or seed yourself.

For a `fixed` phase use them too (`state fixed ph;`): a hand-written
`ph = fract(ph + fixed(dt) * fixed(speed));` rounds every frame, and since `dt`
takes only a few values the error never averages out, so fixtures at different
frame rates drift apart quickly. On firmware older than effect format 4, a
rate rounded to 1/128 turn/s, `ph = fract(ph + dt * floor(speed * 128.0) / 128.0);`,
is exact on the shared `dt` (under 2 turns/s) but lands in step only if started
together.

## Types

`float vec2 vec3 vec4 int bool`, fixed-point `fixed` (Q16.16 — integer maths,
the fast type for per-LED work), `fixed16` (Q1.14) and `fixed8` (Q1.6) (range
±2; mostly for compact buffer storage), float matrices `mat3 mat4`, `struct`s
and fixed-size arrays (`Type name[N]`). Casts: `fixed(x)`, `float(x)`, `int(x)`.
Fixed-point literals: `0.6fx` (= `fixed(0.6)`), `0.6fx16` (= `fixed16(0.6)`),
`0.6fx8` (= `fixed8(0.6)`); `fx16`/`fx8` literals must be below 2.
A vector can be indexed like an array: `v[1]` is `v.y`.

### Matrices (`mat3`, `mat4`)

Column-major, GLSL conventions: `m[c]` is column `c` (a `vec3`/`vec4`), `m[c][r]`
one element (both readable and assignable; a uniform takes constant indices
only). Constructors: `mat4(1.0)` (diagonal; the identity), `mat4(c0, c1, c2, c3)`
(columns), 16 scalars column-major, `mat3(m4)` (upper-left 3×3), `mat4(m3)`.
Operators: `m * v`, `v * m`, `m * m`, `m * s`, `m / s`, `m + m`, `m - m`, `-m`;
`transpose(m)`. Points: `transform(m, p)` with a `mat4` and a `vec3` is the
affine point transform `(m * vec4(p, 1.0)).xyz` (also `transform(mat3, vec2)`);
a direction is `mat3(m) * d`. `uniform mat4 pose;` defaults to the identity;
`state mat4` and locals start at zero (`mat4 m;`).

Matrices cost: a per-LED `mat4 * vec4` is 16 multiplies + 12 adds of float
(~5,000 cycles), `transform(m, p)` 9 + 9. Pre-multiply in `update()` — e.g.
move a world-frame plane into the fixture frame once per frame and keep only
a `dot` per LED (`examples/plane_slice_pose.fx`).

## Inputs

| Name                   | Meaning                                                           |
| ---------------------- | ----------------------------------------------------------------- |
| `time`, `dt`, `frame`  | seconds since start, seconds since last frame, frame counter      |
| `led.pos`              | LED position in METERS, map frame, +Y up                          |
| `led.idx`, `led.count` | LED index, live LED count                                         |
| `led.seg`, `led.s`     | segment id; position along it 0..1 (from endpoint a)              |
| `led.branch`           | branch id                                                         |
| `led.dist`             | geodesic distance 0..1 from the topology root (or a `flood_from`) |
| `led.uv`               | top-down texture coordinate 0..1                                  |

## Storage

- `state float x;` — per-frame state; written by `update()`, read-only in `shade()`.
  Starts at zero, or at an initial value: `state float level = 0.5;` (scalar /
  vector / matrix). The initial value must be a compile-time constant (literals,
  maths over them, `vec3(...)`); a uniform, `time` or another state there is an
  error: set those in `init()`. Keep every state `update()` advances bounded
  (`fract`, `mod`, a reset): see [Run indefinitely](#run-indefinitely-keep-every-state-bounded).
- `void init() { ... }` — optional; runs once before the first `update()` after
  the effect loads (after the initial values). Seed arrays / structs here
  instead of a hand-rolled `state bool inited;` flag.
- `buffer vec3 trail;` — one element per LED, persists; `trail[led.idx]` may be
  written from `shade()` (trails, feedback).
- `texture vec3 img(64, 64);` — a W×H texture; `sample(img, uv)` (bilinear),
  `paint(img, uv, color);`. Can be fed live by `stream_texture`.
- `: fixed8` / `: fixed16` on a buffer/texture element saves device RAM.

## Builtins

Math `sin cos tan abs floor ceil fract sqrt exp log sign min max pow mod step
atan2` (also spelled `atan(y, x)`; one-argument `atan(y)` = `atan2(y, 1.0)`);
matrices `transpose transform`;
vectors `clamp mix smoothstep dot cross length normalize distance`; colour
`hsv2rgb(h, s, v)` (all 0..1) and `palette0/1/2`; noise `hash(x)` / `hash(vec3)`
→ 0..1; textures `sample paint`; topology `seg_count seg_len seg_node node_deg
node_seg node_side term_count term flood_from(node)`.

## Groups (named sets of LEDs)

A fixture can carry LED groups: named, nested sets of LED ids such as `tips`,
`tips.tip3` or `core.face1` (1-4 dot-separated names of `a-z 0-9 _`; a parent
holds all its children's LEDs). `get_groups` lists them; the fixture summary
shows the top of the tree. Query them with a group name **in quotes** (one string
literal, never a variable):

| Builtin              | Value for this LED                                                                        | Group missing / LED not in it |
| -------------------- | ----------------------------------------------------------------------------------------- | ----------------------------- |
| `in_group("p")`      | bool: the LED is in `p` (or any child of it)                                              | `false`                       |
| `group_index("p")`   | int: which child of `p` holds it, 0..n-1 (the FIRST child in order when children overlap) | `-1`                          |
| `group_count("p")`   | int: how many children `p` has (0 for a leaf)                                             | `0`                           |
| `group_t("p")`       | float 0..1: position of the LED within `p`, in LED-id order (first 0, last 1)             | `0.0`                         |
| `group_child_t("p")` | float 0..1: position within whichever child of `p` holds the LED                          | `0.0`                         |

- Call `in_group`, `group_index`, `group_t` and `group_child_t` in `shade()` (or a
  function it calls): they read the current LED. `group_count` works anywhere.
- Keep them in `shade()` itself: there an expression with a group query is cached
  per LED and costs nothing after the first frame. In a helper function or
  `update()` each call costs ~40 cycles per LED (`estimate_effect` says so).
- A group the fixture doesn't have reads as empty (the table's last column): the
  effect still deploys and runs; `deploy_effect` returns `group_warnings` naming
  the fixtures that lack it. One effect works across fixtures with different
  groups: each fixture links its own.
- Group effects need firmware with `fx_link`; older firmware refuses them
  ("update firmware to use groups"). See `examples/group_tips.fx`.

```glsl
vec3 shade(Led led) {
  if (in_group("tips")) {
    float k = float(group_index("tips")) / float(max(group_count("tips"), 1));
    return hsv2rgb(k, 0.8, 1.0) * group_child_t("tips");   // each tip fills base to end
  }
  return vec3(0.0, 0.1, 0.4);
}
```

## Performance (the player has no FPU)

The player is an ESP32-C6 at 160 MHz with no floating-point unit. `shade()` runs
once per LED per frame: at 500 LEDs and 30 fps that is ~10,600 cycles per LED,
and the runtime already spends ~2,600 of them. Every opcode pays ~70 cycles of
interpreter dispatch, even a local load or an integer add, so a fast `shade()`
is a few dozen cheap operations. Measured cycles per call (dispatch included):

| class                    | examples                                                                                              | cycles    |
| ------------------------ | ----------------------------------------------------------------------------------------------------- | --------- |
| int / `fixed` arithmetic | `+ - * min max abs clamp fract floor mix step mod`                                                    | 100–150   |
| `fixed` maths            | `sin`/`cos` of a fixed angle in TURNS 150, `exp` 170, `atan2` 350, `sqrt` 480, `hsv2rgb` 370          | 150–720   |
| float arithmetic         | `+ - *` 195, `/` 350; a `vec3` op pays every lane (`vec3 + vec3` 440)                                 | 195–440   |
| float maths              | `floor` 260, `fract` 340, `sin` 570, `cos` 650, `sqrt` 680, `exp`/`log` 850, `atan2` 1040, `pow` 1800 | 260–1800  |
| float vector / colour    | `smoothstep` 700 per lane, `length(vec3)` 1000, `distance` 1200, `normalize` 1600, `hsv2rgb` 1300     | 700–1600  |
| noise                    | `hash(x)` 185; 3-D value noise from 8 hashes + mixes ≈ 9,000                                          | 185–9,000 |
| conversions, storage     | int/fixed ↔ float 320; buffer read/write 130; `sample(tex, uv)` ≈ 3,800                              | 130–3,800 |

So eight float transcendentals per LED already fill the frame. What keeps an
effect cheap (the fixed-point examples show each technique —
`rainbow_spin.fx`, `plasma_fixed.fx`, `noise_field.fx`):

- **Per-LED maths in `fixed`** (Q16.16; `int` for indices). Read LED inputs as
  fixed — `fixed(led.uv.x)`, `fixed(led.s)`, `fixed(led.pos.y)` load directly
  (the first one costs ~1,200 cycles per LED once, covering all of them) — and
  make every literal fixed: `x * 0.6fx` (or `x * fixed(0.6)`). One float operand turns the expression
  back into soft-float plus two 320-cycle conversions; `compile_effect` warns
  about it (a `warning: perf: …`).
- **Phases in turns.** Keep `state fixed` phases advanced in `update()`
  (`ph = fract(ph + fixed(dt * speed))`); `sin`/`cos` of a fixed argument is an
  integer LUT with 1.0 = one full turn (not 2π). `atan2` of two fixed arguments
  returns turns too (-0.5..0.5).
- **Colour**: `hsv2rgb(h, s, v)` with all three arguments the same fixed type is
  the integer path; return that colour directly from `shade()`. For float colour
  maths keep scalars and build the `vec3` once at the end.
- **Hoist.** Anything that depends only on time/uniforms/state belongs in
  `update()` → `state`. The compiler also hoists frame-invariant expressions
  written in `shade()` and caches up to four per-LED-invariant scalars
  (`atan2`/`length` of `led.pos`, `hash(float(led.idx))`) once per LED — only
  expressions written directly in `shade()` and assigned once to a local, never
  inside your helper functions. For more, fill a `buffer` on the first frame.
- **No float `pow`/`exp`/`smoothstep`/`length` per LED** where a cheap form
  works: `x * x`; in fixed, `clamp((x - a) * k, fixed(0.0), fixed(1.0))` for a
  smoothstep; `dot(d, d) < r * r` for a distance test; multiply by a
  reciprocal instead of dividing by a constant. (`exp` of a fixed argument only
  covers -2..0.69.)
- **No per-LED loops over many items and no per-LED multi-octave noise**: a loop
  multiplies its body by its trip count. Precompute into `state`/buffers, or use
  a fixed-point lattice (`noise_field.fx`).
- `sqrt atan2 pow log tan hsv2rgb` have integer paths only when every argument
  is the same fixed type; `smoothstep hash dot length distance normalize cross`
  are always float (fixed arguments are converted).
- `: fixed8` / `: fixed16` on buffer/texture elements saves RAM.

`estimate_effect` returns the frame estimate and the top cost findings — what
to change and roughly how many cycles per LED each would save. Apply them, then
confirm with `measure_effect`.
