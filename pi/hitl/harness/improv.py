"""Improv-over-BLE packet codec — the device-onboarding RPC layer.

This is the same wire the firmware implements (firmware/player_app/improv_codec.h)
and the host onboarding driver speaks (tools/ble_onboard_server.py): a tiny
`[cmd, len, data…, checksum]` framing over the Improv GATT characteristics. It
is dependency-free and pure so the bytes are unit-testable (see
tests/test_improv.py), mirroring how improv_codec_test.cc and
web/tests/improv.test.ts pin the SAME vectors — device, app, and this test
harness cannot drift.

The bleak-driven transport (scan/connect/write/notify) lives in hitl_improv.py,
which imports this codec; the e2e ships both into the reservation and runs them
with the container's python3 (see pi/hitl/harness/hitl_e2e.py improv_provision).
This module is the authoritative, tested copy of the wire.
"""

from __future__ import annotations

# Improv WiFi BLE UUIDs — must match firmware/player_app/improv_ble.cpp.
SVC = "00467768-6228-2272-4663-277478268000"
CH_STATE = "00467768-6228-2272-4663-277478268001"
CH_ERROR = "00467768-6228-2272-4663-277478268002"
CH_RPC_CMD = "00467768-6228-2272-4663-277478268003"
CH_RPC_RESULT = "00467768-6228-2272-4663-277478268004"

CMD_WIFI_SETTINGS = 0x01
CMD_IDENTIFY = 0x02

# Current-state characteristic (CH_STATE) values — must match IMPROV_STATE_* in
# firmware/player_app/improv_codec.h. PROVISIONED is the device's success signal:
# it is published right before the board drops BLE to go STA-only.
STATE_AUTHORIZED = 0x02
STATE_PROVISIONING = 0x03
STATE_PROVISIONED = 0x04

ERROR_NAMES = {
    0: "none",
    1: "invalid_rpc",
    2: "unknown_command",
    3: "unable_to_connect",
}

# Splanc's reason byte after unable_to_connect: a failed join's error-state value is
# [0x03, reason] (firmware/player_app/improv_codec.h IMPROV_JOIN_FAILURE_*). Byte 0 stays
# the Improv code every client reads; older firmware sends no byte 1.
JOIN_FAILURE_NAMES = {
    1: "not_found",
    2: "password_rejected",
    3: "password_rejected_fell_back",
    4: "enterprise",
    5: "unsupported",
}


def build_wifi_rpc(ssid: str, password: str) -> bytes:
    """Encode a CMD_WIFI_SETTINGS packet: [cmd, len, ssid_len, ssid, pw_len, pw, cksum]."""
    data = bytes([len(ssid)]) + ssid.encode() + bytes([len(password)]) + password.encode()
    body = bytes([CMD_WIFI_SETTINGS, len(data)]) + data
    return body + bytes([sum(body) & 0xFF])


def parse_result(buf: bytes) -> list[str]:
    """Decode an RPC-result packet [cmd, data_len, (len, str)*, cksum] -> strings.

    The wifi-settings result carries one string: the player's redirect URL (its
    http address on the joined network).
    """
    if len(buf) < 3:
        return []
    data_len = buf[1]
    body = buf[2 : 2 + data_len]
    out: list[str] = []
    i = 0
    while i < len(body):
        n = body[i]
        i += 1
        out.append(body[i : i + n].decode("utf-8", "replace"))
        i += n
    return out


def error_name(code: int, reason: int = 0) -> str:
    """ "unable_to_connect", or with Splanc's reason byte "unable_to_connect:password_rejected"."""
    name = ERROR_NAMES.get(code, f"error {code}")
    if code == 3 and reason:
        name += ":" + JOIN_FAILURE_NAMES.get(reason, f"reason {reason}")
    return name
