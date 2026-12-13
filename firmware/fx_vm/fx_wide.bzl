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
