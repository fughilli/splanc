"""Pure verdict logic for the fpga_ws281x HITL E2E (no hardware, no network).

Why frames and not one triggered snapshot: the old check took one triggered
`capture` per port and compared its decoded pixels. The trigger arms at an
arbitrary moment, and when that moment falls inside a frame (an 8-LED frame is
~240 us of a ~17 ms period, so ~1.4 % of captures, ~5.5 % of 4-port runs) the
acquisition itself starts mid-frame. The pre-trigger window can't help: no
samples exist before arming. The decoder then sees the tail of a frame from an
arbitrary bit: "port 3 ws2812: got [(1, 254, 255)] x3 want [(255, 255, 0)] x8",
on main since 2026-11-20 (offsets 8, 9, 17, 23 bits; a 2026-12-21 repro caught
one in 200 captures: the .sr starts HIGH at sample 0, 136 of 192 pulses).

The analyzer's `timing` op segments the line into frames (a LOW >= reset_us
ends one) on one clock for every channel, and marks the two kinds of frame a
window can cut: the first, when the capture opened inside it (`truncated`, with
`gap_before_us` null because the idle before it was never seen), and the last
(`truncated`). A frame counts as complete only with a measured gap before it
and no truncation, so the verdict uses only those, and asks that
EVERY complete frame carry the expected pixels (a real corruption can't hide
behind one good frame).

Sample rate: the capture asks for 24 MHz. At the broker's 12 MHz default,
rig-1's FX2 returns ~1 in 6 multi-channel captures spliced: every channel shows
the same ~28 us hole mid-frame (WS LOW, SPI CS high and CLK idle), stretching a
97-byte STREAM from ~165 us to 236-313 us, while a kernel trace on the Pi
(spi_set_cs / spi_transfer_*) shows one contiguous transfer and one CS pair per
message for those same captures. GPIO CS moves only in software, so the hole
is the analyzer's. 2026-12-21: 0/40 single-channel and 0/20 four-channel at
24 MHz vs 7/40 four-channel at 12 MHz (interleaved); the full verdict passed
100/100 at 24 MHz (3352 complete frames) vs 25/30 at 12 MHz.
"""

from __future__ import annotations

from typing import Dict, Iterable, List, Sequence, Tuple

RGB = Tuple[int, int, int]


def channel_blocks(res: dict) -> Dict[str, dict]:
    """{channel: block} from a timing response: `channels[]` for a multi-channel
    capture, else the top-level block keyed by its capture channel."""
    blocks = res.get("channels")
    if isinstance(blocks, list) and blocks:
        return {str(b.get("channel")): b for b in blocks}
    ch = (res.get("capture") or {}).get("channel")
    return {str(ch): res}


def is_complete(frame: dict) -> bool:
    """A frame the window saw whole: an idle gap before it, not cut at the end."""
    if frame.get("gap_before_us") is None:
        return False
    if frame.get("truncated") or "truncated" in (frame.get("flags") or []):
        return False
    return True


def complete_frames(block: dict) -> List[List[RGB]]:
    """Decoded pixels of each complete frame in `block`, in order."""
    out: List[List[RGB]] = []
    for f in block.get("frames") or []:
        if is_complete(f):
            out.append([(p["r"], p["g"], p["b"]) for p in (f.get("pixels") or [])])
    return out


def check_port(block: dict, want: Sequence[RGB], min_frames: int = 1) -> List[str]:
    """Errors for one port's channel block (empty = pass).

    Passes when at least `min_frames` complete frames exist and every one of them
    starts with `want` (a longer strip's trailing dark LEDs are ignored)."""
    frames = complete_frames(block)
    listed = len(block.get("frames") or [])
    if len(frames) < min_frames:
        return [
            f"{len(frames)} complete frame(s) of {listed} listed (need {min_frames}): "
            "is the window shorter than two frame periods, or the line idle?"
        ]
    errors = []
    want = list(want)
    for i, px in enumerate(frames):
        if px[: len(want)] != want:
            errors.append(f"complete frame {i}: got {px[:len(want)]} want {want}")
    return errors


def check_ports(
    res: dict, channels: Iterable[str], wants: Sequence[Sequence[RGB]], min_frames: int = 1
) -> List[str]:
    """Errors across ports: `channels[p]` must carry `wants[p]`."""
    blocks = channel_blocks(res)
    errors: List[str] = []
    for p, (ch, want) in enumerate(zip(channels, wants)):
        block = blocks.get(ch)
        if block is None:
            errors.append(f"port {p} ({ch}): channel missing from the capture")
            continue
        errors += [f"port {p} ({ch}) ws2812: {e}" for e in check_port(block, want, min_frames)]
    return errors


def window_ms(fps_floor: float = 20.0) -> int:
    """A window long enough for >= 2 complete frames at any rate >= fps_floor:
    up to one period cut at each end plus two whole ones."""
    return int(round(1000.0 / fps_floor * 3 + 10))
