// The Bluetooth player link's frame limits: the one place they are written down.
//
// ble_ffi.rs reads BLE_PLAYER_FRAME_MAX from this file at compile time (include_str!), the
// update code reports BLE_OTA_MAX_CHUNK as max_chunk on a Bluetooth link, and the HITL fake
// (pi/hitl/tests/test_p4_bare_start.py) reads both from here. Change a number here only.
#pragma once

// The largest player frame (its [u32 BE len] header not counted) the lamp takes over
// Bluetooth. A longer one is skipped whole and answered with error "frame_too_large".
#define BLE_PLAYER_FRAME_MAX 1536

// The most a client message's envelope adds around an update chunk's data. Measured bound:
// ClientMessage.ota_chunk (field 71: 2-byte tag, 2-byte length) around OtaChunk's offset
// (1 + 5), data header (1 + 2) and inflated_len (1 + 5) is 19 bytes.
#define BLE_PLAYER_ENVELOPE_MAX 64

// max_chunk on a Bluetooth link: the largest update chunk whose frame still fits, rounded
// down to 256 bytes (1280).
#define BLE_OTA_MAX_CHUNK (((BLE_PLAYER_FRAME_MAX - BLE_PLAYER_ENVELOPE_MAX) / 256) * 256)
