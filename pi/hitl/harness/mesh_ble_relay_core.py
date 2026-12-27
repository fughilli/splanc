"""mesh_ble_relay's pure logic (no hardware): did every change reach the Bluetooth-only lamp (d),
although its parent (b) heard each one repeated by another member first."""

from __future__ import annotations

# Changes the parent may miss on the air, and repeats it may not hear: not what this test is
# about. The Bluetooth-only lamp may miss no more changes than its parent did.
AIR_MISS_MAX = 3


def problems(sent: int, applied: dict[str, int | None], repeats: int | None) -> list[str]:
    """`sent` changes; `applied` is what b's and d's own counter (`ctl_ok`) says each applied,
    `repeats` how many repeats b heard meanwhile; None if a counter could not be read."""
    unread = sorted(k for k, v in applied.items() if v is None)
    if repeats is None:
        unread.append("b's repeats")
    if unread:
        return [f"no counter from {', '.join(unread)}"]
    why = []
    for k, v in sorted(applied.items()):
        if v > sent:
            why.append(f"{k} applied {v} of {sent} changes (some twice)")
    if applied["b"] < sent - AIR_MISS_MAX:
        why.append(f"the parent got only {applied['b']} of {sent} changes")
    if repeats < sent - AIR_MISS_MAX:
        why.append(f"the parent heard only {repeats} repeats of {sent} changes: nothing proven")
    if applied["d"] < applied["b"]:
        why.append(
            f"the Bluetooth-only lamp got {applied['d']} of {sent} changes, "
            f"its parent {applied['b']}"
        )
    return why
