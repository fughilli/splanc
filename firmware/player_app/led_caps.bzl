"""Single source of truth for the firmware's hardware LED capacity.

The C6 drives `LED_CHANNELS` WS2812 outputs (GPIO20 + GPIO14 by default), each up
to `MAX_LEDS_PER_CHANNEL` LEDs; `MAX_LEDS` is the total across them. The channels
form ONE global LED index space (channel 0's LEDs first), so `MAX_LEDS` sizes the
render buffer, the PARLIO/GDMA transmit buffer (9 B/LED: both channels at the
per-channel cap clock out in parallel as one 2-lane frame), the per-LED map /
topology / room caches (ffi.rs `FX_TOPO_CAP`) and the default advertised
code-book count (main.cpp `kMaxLeds`, led_config.h `NUM_LEDS`).
`MAX_LEDS_PER_CHANNEL` bounds set_hardware_config / set_led_count per channel and
is advertised in hardware_config_state.board.max_leds_per_channel.

Both are COMPILE-TIME constants in both languages, injected from here by
//firmware/player_app/BUILD.bazel:

  * C/C++ — as `-DLM_MAX_LEDS` / `-DLM_MAX_LEDS_PER_CHANNEL` (each cc_binary's
    `local_defines`); main.cpp, led_config.h and ws2812_parlio.cpp derive their
    constants from them (and #error without them).
  * Rust  — as the `LM_MAX_LEDS` / `LM_MAX_LEDS_PER_CHANNEL` rustc_env; ffi.rs
    reads them with `env!()` in a const context.

Change the cap in ONE place: here. Every LED of capacity costs ~42 B of static
RAM out of the heap the netstack needs (docs/design/ram-budget.md "LED
capacity"), and the WS2812 wire caps the frame rate at 30 µs per LED of the
longest channel (1024 LEDs ≈ 31 ms ≈ 30 fps; docs/user-guide.md "Hardware
limits").
"""

LED_CHANNELS = 2
MAX_LEDS_PER_CHANNEL = 1024
MAX_LEDS = LED_CHANNELS * MAX_LEDS_PER_CHANNEL

# The ESP32-C3 (the LED badge: a 10x10 matrix on one channel; 400 KB SRAM shared with
# ~88 KB of IRAM, RMT backend). Its RAM has to hold the vendor Wi-Fi driver, the BLE
# controller (~54 KB) and the TLS server together, so everything per-LED is sized for
# the badge, not for a C6 lamp: 128 LEDs in all (one channel may take all of them),
# every LED of capacity being ~42 B of static RAM. docs/design/c3-netstack-port.md, RAM.
C3_MAX_LEDS_PER_CHANNEL = 128
C3_MAX_LEDS = 128

# The C3's FX VM buffer arena (ffi.rs FX_ARENA, 24 KiB elsewhere): an f32 vec4 trail on
# 128 LEDs is 2 KiB, so 8 KiB holds about four of them plus the memo cache; the VM
# clamps a program that wants more. And its topology geometry arena (ffi.rs ARENA_MEM,
# 12 KiB elsewhere): a 462-LED scan took ~4.1 KB, a 100-LED one ~1 KB.
C3_FX_ARENA_BYTES = 8 * 1024
C3_TOPO_ARENA_BYTES = 4 * 1024

# The largest effect (.fxb) a player holds per deck: ffi.rs FX_MAX_BYTES (each of the
# two decks keeps a static buffer of it) and main.cpp's netstack upload stage
# (kRxCap). The C6 keeps 4 KiB: the buffers come out of the heap its TLS sessions
# need. The P4 has megabytes of PSRAM, so it takes 16 KiB.
FX_MAX_BYTES = 4 * 1024
P4_FX_MAX_BYTES = 16 * 1024

# The desktop host player's firmware effects engine (//pi/player_rs:player_host
# --engine firmware, `:player_ffi_host_player`) runs this same ffi.rs over network
# outputs (Art-Net, DDP) with RAM to spare: one index space of up to 64Ki LEDs (a
# 20x20x20 voxel cube is 8,000; a 40x20x40 world 32,000) on one channel, and a
# 16 MiB FX arena so per-LED effect buffers (an f32 vec4 trail is 16 B/LED) fit
# that map. Static, zero-initialised .bss: pages are only touched as used.
#
# Effects (.fxb) are capped at 1 MiB there, past anything the format's header can
# address (u16 manifest / code lengths, u16 x 4 B consts: ~385 KiB + the buffer
# table and memo trailer), so in practice any compiled effect loads. (The C6
# keeps its tight 4 KiB.)
HOST_PLAYER_MAX_LEDS = 65536
HOST_PLAYER_FX_ARENA_BYTES = 16 * 1024 * 1024
HOST_PLAYER_FX_MAX_BYTES = 1024 * 1024

def _defines(total, per_channel, fx = FX_MAX_BYTES):
    return ["LM_MAX_LEDS=%d" % total, "LM_MAX_LEDS_PER_CHANNEL=%d" % per_channel, "LM_FX_MAX_BYTES=%d" % fx]

def _env(total, per_channel, fx = FX_MAX_BYTES):
    return {"LM_MAX_LEDS": "%d" % total, "LM_MAX_LEDS_PER_CHANNEL": "%d" % per_channel, "LM_FX_MAX_BYTES": "%d" % fx}

def led_cap_defines():
    """`local_defines` for the C/C++ side (per target chip)."""
    return select({
        "@embedded//platforms:is_esp32c3": _defines(C3_MAX_LEDS, C3_MAX_LEDS_PER_CHANNEL),
        "@embedded//platforms:is_esp32p4": _defines(MAX_LEDS, MAX_LEDS_PER_CHANNEL, P4_FX_MAX_BYTES),
        "//conditions:default": _defines(MAX_LEDS, MAX_LEDS_PER_CHANNEL),
    })

def _c3_env():
    env = _env(C3_MAX_LEDS, C3_MAX_LEDS_PER_CHANNEL)
    env["LM_FX_ARENA_BYTES"] = "%d" % C3_FX_ARENA_BYTES
    env["LM_TOPO_ARENA_BYTES"] = "%d" % C3_TOPO_ARENA_BYTES
    env["LM_PLAYER_NAME"] = "esp32c3-player"
    return env

def led_cap_rustc_env():
    """`rustc_env` for ffi.rs (per target chip; the host build takes the C6's)."""
    return select({
        "@embedded//platforms:is_esp32c3": _c3_env(),
        "@embedded//platforms:is_esp32p4": _env(MAX_LEDS, MAX_LEDS_PER_CHANNEL, P4_FX_MAX_BYTES),
        "//conditions:default": _env(MAX_LEDS, MAX_LEDS_PER_CHANNEL),
    })

def host_player_rustc_env():
    """`rustc_env` for the desktop host player's ffi.rs (`:player_ffi_host_player`).

    Returns:
      The rustc_env dict: the LED caps plus the FX arena and effect-size caps.
    """
    env = _env(HOST_PLAYER_MAX_LEDS, HOST_PLAYER_MAX_LEDS, HOST_PLAYER_FX_MAX_BYTES)
    env["LM_FX_ARENA_BYTES"] = "%d" % HOST_PLAYER_FX_ARENA_BYTES
    return env
