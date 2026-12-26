"""mesh_ble_relay's pure logic (no hardware): did every change reach the Bluetooth-only lamp,
whichever member is its parent."""

from __future__ import annotations

# Changes one member may miss on the air (unacked broadcasts, no repeats here): not what this
# test is about. The Bluetooth-only lamp may miss no more than its parent did.
AIR_MISS_MAX = 3


def leg_problems(parent: str, sent: int, applied: dict[str, int | None]) -> list[str]:
    """One leg: `sent` changes with `parent` linked to d; `applied` is what each lamp's own
    counter (`ctl_ok`) says it applied, None if it could not be read."""
    unread = sorted(k for k, v in applied.items() if v is None)
    if unread:
        return [f"parent {parent}: no counter from {', '.join(unread)}"]
    why = []
    for k, v in sorted(applied.items()):
        if v > sent:
            why.append(f"parent {parent}: {k} applied {v} of {sent} changes (some twice)")
        elif k != "d" and v < sent - AIR_MISS_MAX:
            why.append(f"parent {parent}: member {k} got only {v} of {sent} changes")
    if applied["d"] < applied[parent]:
        why.append(
            f"parent {parent}: the Bluetooth-only lamp got {applied['d']} of {sent} changes, "
            f"its parent {applied[parent]}"
        )
    return why
