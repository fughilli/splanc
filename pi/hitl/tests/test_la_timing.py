"""Logic-analyzer timing requests: multi-channel captures at 24 MHz, every caller.

The rigs' FX2 analyzers splice some multi-channel 12 MHz acquisitions for their
whole length (the same ~28 us hole on every channel, inside every frame), so a
two-or-more-channel timing capture must not ride the broker's 12 MHz default
(la_timing.py has the measurements).
"""

import re
from pathlib import Path

import la_timing


def test_multi_channel_defaults_to_24_mhz():
    body = la_timing.timing_request("c6-a", 5000, channels=["D6", "D7"], include_frames=True)
    assert body == {
        "op": "timing",
        "unit": "c6-a",
        "duration_ms": 5000,
        "channels": ["D6", "D7"],
        "samplerate": "24m",
        "include_frames": True,
    }
    assert (
        la_timing.timing_request("u", 60, channels=("D0", "D2", "D4", "D6"))["samplerate"] == "24m"
    )


def test_single_channel_keeps_the_broker_default():
    assert "samplerate" not in la_timing.timing_request("u", 15000)
    assert "samplerate" not in la_timing.timing_request("u", 15000, channels=["D3"])


def test_an_explicit_rate_wins():
    assert (
        la_timing.timing_request("u", 100, channels=["D0", "D1"], samplerate="12m")["samplerate"]
        == "12m"
    )
    assert la_timing.timing_request("u", 100, samplerate="6m")["samplerate"] == "6m"


def test_broker_options_pass_through():
    body = la_timing.timing_request(
        "u",
        200,
        include_pixels=True,
        max_pixel_frames=64,
        include_edges=True,
        edges_format="uvarint",
    )
    assert (
        body["include_pixels"]
        and body["max_pixel_frames"] == 64
        and body["edges_format"] == "uvarint"
    )


def _sources():
    try:
        from python.runfiles import runfiles

        r = runfiles.Create()
        roots = [Path(r.Rlocation("_main/pi/hitl/" + d)) for d in ("harness", "phone")]
    except Exception:  # noqa: BLE001 - outside bazel: the source tree
        here = Path(__file__).resolve().parent.parent
        roots = [here / "harness", here / "phone"]
    files = [p for root in roots for p in root.rglob("*.py")]
    assert any(p.name == "hitl_fpga_ws281x.py" for p in files), roots
    return files


# A hand-built timing body: {"op": "timing", ...} or dict(op="timing", ...).
_RAW_TIMING = re.compile(r"""["']op["']\s*:\s*["']timing["']|\bop\s*=\s*["']timing["']""")


def test_every_timing_capture_goes_through_la_timing():
    hits = [
        f"{p.name}: {line.strip()}"
        for p in _sources()
        if p.name != "la_timing.py"
        for line in p.read_text(encoding="utf-8").splitlines()
        if _RAW_TIMING.search(line) and not line.lstrip().startswith("#")
    ]
    assert not hits, (
        "build logic-analyzer timing requests with la_timing.timing_request "
        "(multi-channel captures need 24 MHz):\n" + "\n".join(hits)
    )


def test_the_scan_catches_hand_built_bodies():
    assert _RAW_TIMING.search('    body = {"op": "timing", "unit": unit}')
    assert _RAW_TIMING.search("            'op': 'timing',")
    assert _RAW_TIMING.search('    b = dict(op="timing", unit=u)')
    assert not _RAW_TIMING.search('    {"op": "capture", "unit": device}')
