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
overrides the compilation mode's -Copt-level."""

COLD_CRATE_RUSTC_FLAGS = select({
    "@embedded//platforms:is_esp32c3": ["-Copt-level=s"],
    "@embedded//platforms:is_esp32c6": ["-Copt-level=s"],
    "@embedded//platforms:is_esp32p4": ["-Copt-level=s"],
    "//conditions:default": [],
})
