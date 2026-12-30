# Using the fixture's shape

What makes Splanc different: the effect knows where every LED is.

## The map frame

- Units are **meters**. `led.pos` is `[x, y, z]`.
- **+Y is up** (gravity-levelled maps align −Y with measured gravity).
- The origin is wherever the mapping put it (positions can be negative). For a
  normalized position use `led.uv`: X and Y scaled over the map's extent to
  0..1, so **`led.uv.y` is height, 0 = lowest LED, 1 = highest** — no bounds
  needed (see `examples/height_gradient.fx`).
- For absolute measures (a 30 cm wave, "the top half metre") use `led.pos`
  with sizes from `splanc://fixture/summary` (`bounding_box_m`). Uniform ranges
  can't have negative bounds, so expose sizes/offsets as positive uniforms.
- `radius_m` in the same summary is how far the LEDs sit from their centroid
  (min, p10, median, p90, max). A shell has min ≈ max; a core with outer tips
  or arms has a wide spread. **Pick out parts of a fixture with LED groups**
  (`get_groups`) rather than radius thresholds when it has them: a map's scale
  comes from the capture and can be off, but groups are exact.

## Topology: the fixture as a graph

The map's topology splits the fixture into **segments** (runs of LEDs along a
strip, wire or branch) joined at **branch points**:

- `led.seg` — which segment; `led.s` — 0..1 along it. Pulses along strips:
  `fract(led.s - ph)` with `ph = fract(ph + dt * speed);` in `update()` (a
  speed knob is integrated, never `time * speed` — that jumps when the knob
  moves; `effect-language.md` § Rate controls).
- `led.dist` — geodesic distance 0..1 from the root, along the fixture (not
  straight-line). Waves that flow through the structure: `fract(led.dist - time)`.
- `flood_from(node)` (in `update()`) re-roots `led.dist`; `term_count()` /
  `term(k)` enumerate the endpoints, for waves that start at a random tip.
- `seg_len(seg)` is a segment's length (compare segments; don't assume units).

Without topology (a fixture mapped but not segmented), `led.seg`/`led.s`/`led.dist`
carry no structure — the summary's `topology` is null. Use `led.pos` instead.

## Finding and defining groups

Groups name parts of a fixture (`tips.tip3`, `core.face1`) so an effect can treat
them differently (`effect-language.md` "Groups"). The workflow:

1. `get_groups` — what the fixture has already (`tree_text` is an outline with
   LED counts). Existing groups belong to the user: never replace or delete them
   without asking.
2. `suggest_groups` — a proposal from the shape (writes nothing): `tips` = the
   branches that end away from the centre (on a radiolarian, its spikes), `core` =
   the rest, `faces` = clusters on the core shell; also `segments`, `channels`,
   `bands` (height quartiles) when asked with `kinds`. It returns each group's
   LED ranges, why, its id-run count (`stats.fragmentation`: many runs make a
   bigger group module, so prefer groups that follow the wiring) and a plot.
3. Show the user the proposal (and the plot) and confirm the names.
4. `set_groups {groups: [{path, ranges: [[start, count]]}], mode}` — `replace`
   (default), `merge` (add/replace paths) or `delete`; `copy_from` copies another
   fixture's groups. Running group effects relink at once.
5. `plot_fixture {color_by: "group"}` (optionally `group: "tips"` to colour by its
   children) to check them on the shape.

LED ids are the wiring order (channel 0's LEDs first), the same ids as `led.idx`
and the map. `group_t` runs in LED-id order, so "from base to tip" assumes the
tip is wired from its base outward: check with `plot_fixture` (wiring order is
drawn) and say so if it isn't.

## Choosing coordinates

| The user wants...                     | Use                    |
| ------------------------------------- | ---------------------- |
| "rising", "sunset", "fill from below" | `led.uv.y` (0..1)      |
| "flowing along the branches/strips"   | `led.dist` or `led.s`  |
| "ripples from the centre"             | `distance(led.pos, c)` |
| an image / video on the fixture       | `sample(img, led.uv)`  |
| sparkle, randomness per LED           | `hash(float(led.idx))` |

Preview with `preview_effect` to check the effect reads well on THIS shape — a
gradient along X on a fixture that is tall and narrow shows almost nothing.
