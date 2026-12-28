"""Per-crate Rust optimization level for the flash-limited ESP32 images.

rules_rust compiles every crate at the compilation mode's opt-level (-c opt: 3).
Flash is the scarce resource on the C6 player and on the P4 (whose image must fit
its 3 MiB OTA slot), so crates that never run on the per-frame render path
(protocol handling, upload decoders, the JIT *compiler*, mDNS, OTA, the
system-mode tracker, the mesh and swarm_net layers) build for size instead (about
45 KB on the P4). Hot crates (fx_vm, the player FFI's render glue, pattern,
keypoint, sensor, fps, view) keep O3.
Host and wasm builds are unaffected (the select only matches the ESP RISC-V
platforms). A target's rustc_flags come last on rustc's command line, so this
overrides the compilation mode's -Copt-level.

On the C6 and the P4 they also build as one codegen unit (-Ccodegen-units=1): rustc then
sees the whole crate when it inlines and drops duplicate monomorphizations, and the C6 app
image is about 18 KB smaller with ledmapper_player_ffi included (its OTA slot keeps 64 KiB
free: //firmware/loader:layout_test). On the P4, this and ledmapper_player_ffi built for
size took 77,776 B off the released image (its 3 MiB slot: //tools/image_size), measured
for frame time with //pi/hitl/harness:p4_frame_ab at 1024+1024 LEDs with Ethernet. It
inlines more, so a large callee can land in a deep caller's frame: stack_bound_test
catches it; keep such a callee #[inline(never)]."""

COLD_CRATE_RUSTC_FLAGS = select({
    "@embedded//platforms:is_esp32c3": ["-Copt-level=s"],
    "@embedded//platforms:is_esp32c6": ["-Copt-level=s", "-Ccodegen-units=1"],
    "@embedded//platforms:is_esp32p4": ["-Copt-level=s", "-Ccodegen-units=1"],
    "//conditions:default": [],
})

# As COLD_CRATE_RUSTC_FLAGS, but -Copt-level=z on the C6, whose image is the one short of flash
# (#2017). Only for crates that stay off the per-frame path. At z, core's sort_unstable is a
# recursive quicksort, which stack_bound_test refuses: use an insertion sort for short lists
# (firmware/mesh/src/sort.rs).
TINY_CRATE_RUSTC_FLAGS = select({
    "@embedded//platforms:is_esp32c3": ["-Copt-level=s"],
    "@embedded//platforms:is_esp32c6": ["-Copt-level=z", "-Ccodegen-units=1"],
    "@embedded//platforms:is_esp32p4": ["-Copt-level=s", "-Ccodegen-units=1"],
    "//conditions:default": [],
})
