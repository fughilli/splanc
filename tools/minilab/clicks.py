#!/usr/bin/env python3
"""TEST ONLY: plays a click track of known tempo on this Mac, for minilab.py's beat summary.

    python3 clicks.py --bpm 120 --seconds 180 [--volume 0.3]

Prints the computer's time (µs) when playing starts; `minilab.py summary DIR --bpm 120` gives
the F-measure. Only between 9 and 21 h local time, unless --any-time.
"""

from __future__ import annotations

import argparse
import array
import math
import os
import subprocess
import sys
import tempfile
import time
import wave

RATE = 44100


def track(bpm: float, seconds: float) -> array.array:
    """16-bit mono samples: a 15 ms 1.5 kHz burst on every beat."""
    out = array.array("h", bytes(2 * int(RATE * seconds)))
    n = int(RATE * 0.015)
    burst = [
        int(28000 * math.exp(-5 * i / n) * math.sin(2 * math.pi * 1500 * i / RATE))
        for i in range(n)
    ]
    beat = 0
    while (at := round(beat * 60 / bpm * RATE)) + n < len(out):
        out[at : at + n] = array.array("h", burst)
        beat += 1
    return out


def main() -> int:
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("--bpm", type=float, required=True)
    ap.add_argument("--seconds", type=float, default=180)
    ap.add_argument("--volume", type=float, default=0.3, help="0 to 1")
    ap.add_argument("--any-time", action="store_true")
    ap.add_argument("--file", help="write the track here and don't play it")
    a = ap.parse_args()
    if not 40 <= a.bpm <= 240 or not 0 <= a.volume <= 1:
        ap.error("--bpm 40 to 240, --volume 0 to 1")
    if not (a.any_time or a.file or 9 <= time.localtime().tm_hour < 21):
        print("not played: it is night here (--any-time plays anyway)")
        return 1
    path = a.file or os.path.join(tempfile.mkdtemp(prefix="minilab-"), "clicks.wav")
    data = track(a.bpm, a.seconds)
    if sys.byteorder == "big":
        data.byteswap()
    with wave.open(path, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(RATE)
        w.writeframes(data.tobytes())
    if a.file:
        return 0
    print("playing %g clicks a minute from %d" % (a.bpm, time.time_ns() // 1000), flush=True)
    try:
        return subprocess.run(["afplay", "-v", str(a.volume), path]).returncode
    finally:
        os.remove(path)
        os.rmdir(os.path.dirname(path))


if __name__ == "__main__":
    sys.exit(main())
