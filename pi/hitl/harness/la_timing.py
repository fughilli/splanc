"""Request bodies for the shared logic analyzer's "timing" op (pure, unit-tested).

Every HITL test that posts {"op": "timing"} to /shared/logic-analyzer builds the
body here, so the sample-rate rule below holds for all of them
(//pi/hitl/tests:hitl_test fails a harness file that builds its own).

The rule: two or more channels are captured at 24 MHz, not the broker's 12 MHz
default. On the rigs' FX2 analyzers, a multi-channel acquisition at 12 MHz
sometimes comes back spliced for its whole length. Every channel shows the same
~28 us hole inside frames (WS2812 LOW, SPI CS high, CLK idle), so every frame
in that capture decodes wrong. A kernel trace on the DUT Pi showed clean SPI for
those same captures, so the hole is the analyzer's (fpga_ws281x_core.py).
Measured 2026-12-21 on rig-1, 4 channels, interleaved:

| rate   | window   | spliced captures |
|--------|----------|------------------|
| 12 MHz | 160 ms   | 0/15 (an earlier run: 7/40) |
| 12 MHz | 500 ms   | 1/15 |
| 12 MHz | 1.5 s    | 4/15 |
| 12 MHz | 7 s      | 0/10 |
| 24 MHz | 160 ms .. 7 s | 0/55 (and 0/100 in fpga_ws281x verdict runs) |

24 MHz held 4 channels for 7 s with no sample shortfall.

Single-channel captures keep the broker's default rate: no splice was seen at
12 MHz on one channel (0/40), and 12 MHz halves the data for long single-line
captures such as wifi_cadence's.
"""

from __future__ import annotations

from typing import Optional, Sequence

TIMING_OP = "timing"
MULTI_CHANNEL_RATE = "24m"


def default_samplerate(channels: Optional[Sequence[str]]) -> Optional[str]:
    """The rate to request when the caller didn't pick one: 24 MHz for two or more
    channels, otherwise None (the broker's default)."""
    if channels is not None and len(channels) >= 2:
        return MULTI_CHANNEL_RATE
    return None


def timing_request(
    unit: str,
    duration_ms: int,
    channels: Optional[Sequence[str]] = None,
    samplerate: Optional[str] = None,
    **opts,
) -> dict:
    """A timing-op body. `channels` None uses the unit's mapped tap. An explicit
    `samplerate` wins over the default; any other broker option (include_frames,
    include_pixels, max_pixel_frames, include_edges, ...) passes through `opts`."""
    body = {"op": TIMING_OP, "unit": unit, "duration_ms": int(duration_ms)}
    if channels is not None:
        body["channels"] = list(channels)
    rate = samplerate or default_samplerate(channels)
    if rate:
        body["samplerate"] = rate
    body.update(opts)
    return body
