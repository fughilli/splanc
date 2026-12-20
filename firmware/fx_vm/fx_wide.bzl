"""The `fx_wide` cfg: 512 state + uniform slots (fx_vm MAX_STATE /
MAX_UNIFORM_SLOTS, osc MAX_SLOTS) on every build but the C6/C3 players, which
keep 128 for RAM. Crates that size anything by the VM's slot counts take
`rustc_flags = FX_WIDE_FLAGS` so they always agree with the VM they link.
"""

FX_WIDE_FLAGS = select({
    "@embedded//platforms:is_esp32c6": ["--check-cfg=cfg(fx_wide)"],
    "@embedded//platforms:is_esp32c3": ["--check-cfg=cfg(fx_wide)"],
    "//conditions:default": ["--check-cfg=cfg(fx_wide)", "--cfg=fx_wide"],
})

# fx_vm itself also takes `fx_lanes` (the lane executor, src/lanes.rs) on every
# build but the C6/C3 players, and the P4 adds `fx_pie` (the PIE kernels behind
# it, pie/pie_kernels.S; docs/design/p4-pie-simd.md).
FX_VM_FLAGS = FX_WIDE_FLAGS + [
    "--check-cfg=cfg(fx_lanes)",
    "--check-cfg=cfg(fx_pie)",
    "--check-cfg=cfg(feature, values(\"profile\"))",
] + select({
    "@embedded//platforms:is_esp32c6": [],
    "@embedded//platforms:is_esp32c3": [],
    "@embedded//platforms:is_esp32p4": [
        "--cfg=fx_lanes",
        "--cfg=fx_pie",
    ],
    "//conditions:default": ["--cfg=fx_lanes"],
})
