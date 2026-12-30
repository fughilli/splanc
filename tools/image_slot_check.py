#!/usr/bin/env python3
"""Fail when a firmware image doesn't fit the flash slot it is installed into.

A device refuses an OTA package whose image is bigger than its target slot ("too_large",
firmware/ota/src/session.rs): firmware-v1.19.2's P4 image was 1,744 B over its 3 MiB slot
and no P4 lamp could take it. CI runs this on every PR against the images built exactly as
release.yaml builds them (the P4 with --//firmware/p4:tracker), so an oversize image fails
the PR, not a release.

    image_slot_check.py [--report-only] IMAGE.bin PARTITIONS.csv SLOT[,SLOT...]
                        [IMAGE.bin PARTITIONS.csv SLOT ...]

Each triple is checked against the smallest of the named slots (an A/B layout has two).
Prints the headroom of each and exits 1 if any image is over. --report-only annotates an
oversize image as a warning and exits 0 (while main is known to be over: the PR that
brings it back under the slot makes the gate fail again).
"""

from __future__ import annotations

import os
import sys


def parse_size(v: str) -> int:
    v = v.strip()
    mult = 1
    if v[-1:] in ("K", "k"):
        mult, v = 1024, v[:-1]
    elif v[-1:] in ("M", "m"):
        mult, v = 1024 * 1024, v[:-1]
    return int(v, 0) * mult


def slot_sizes(csv_text: str) -> dict[str, int]:
    """name -> size of every partition in an ESP-IDF partition table CSV."""
    out: dict[str, int] = {}
    for line in csv_text.splitlines():
        line = line.split("#", 1)[0].strip()
        if not line:
            continue
        cols = [c.strip() for c in line.split(",")]
        if len(cols) < 5 or not cols[4]:
            continue
        out[cols[0]] = parse_size(cols[4])
    return out


def check(image_size: int, sizes: dict[str, int], slots: list[str]) -> tuple[int, int]:
    """(slot size, headroom) for an image against the smallest of `slots`."""
    missing = [s for s in slots if s not in sizes]
    if missing:
        raise ValueError(f"no partition named {', '.join(missing)} (have {', '.join(sizes)})")
    slot = min(sizes[s] for s in slots)
    return slot, slot - image_size


def main(argv: list[str]) -> int:
    report_only = "--report-only" in argv
    argv = [a for a in argv if a != "--report-only"]
    if len(argv) == 0 or len(argv) % 3 != 0:
        print(__doc__, file=sys.stderr)
        return 2
    over = False
    for i in range(0, len(argv), 3):
        image, csv, slots = argv[i], argv[i + 1], argv[i + 2].split(",")
        with open(csv, encoding="utf-8") as f:
            sizes = slot_sizes(f.read())
        size = os.path.getsize(image)
        slot, room = check(size, sizes, slots)
        name = os.path.basename(image)
        print(
            f"{name}: {size} B in {'/'.join(slots)} of {slot} B ({os.path.basename(csv)}): {room} B headroom"
        )
        if room < 0:
            over = True
            kind = "warning" if report_only else "error"
            print(
                f"::{kind}::{name} is {-room} B over its {slot} B slot: devices refuse it (too_large)"
            )
    return 1 if over and not report_only else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
