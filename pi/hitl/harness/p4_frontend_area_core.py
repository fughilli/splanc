"""The P4 front-end area gate's pure half (hitl_p4_frontend_area.py): what the P4's serial
log must show after each step, a partition table with something in the areas, where a
payload's front end starts, and late frames while an update writes the slot vs the area.

firmware/p4/frontend_area/frontend_area.h has the layout: the C6 front end the P4 carries
lives in a 2 MB area per app slot above the partition table (0x700000, 0x900000).
"""

from __future__ import annotations

import hashlib
import re
import struct
from dataclasses import dataclass, field

AREAS = {0x010000: 0x700000, 0x400000: 0x900000}
AREA_SIZE = 0x200000

# The P4's own lines (carried_bundle.cpp, ota_p4.cpp, link_transport.cpp).
AREAS_USABLE = re.compile(r"\[c6\] front-end areas: .*: usable")
AREAS_NOT_USABLE = re.compile(r"\[c6\] front-end areas: .*NOT usable")
BUNDLE_IN_SLOT = re.compile(r"\[c6\] bundle: after the image in (\w+)")
BUNDLE_MISSING = re.compile(r"\[c6\] bundle: not in this slot's area")
INTO_AREA = re.compile(r"front end: (\d+) B into (\w+)'s area at 0x([0-9a-f]+)")
C6_UP = re.compile(r"\[link\] C6 front end up over SDIO")
C6_NO_COMPARE = re.compile(r"this P4 holds no front end to compare")
RUNNING = re.compile(r"Loaded app from partition at offset 0x([0-9a-f]+)")


def image_len(app: bytes) -> int:
    """An ESP app image's length from its headers (frontend_area.h: fe_area::ImageEnd)."""
    if len(app) < 24 or app[0] != 0xE9:
        raise ValueError("not an ESP app image")
    segments, hash_appended = app[1], app[23] == 1
    pos = 24
    for _ in range(segments):
        (n,) = struct.unpack_from("<I", app, pos + 4)
        pos += 8 + n
    pos = (pos + 1 + 15) & ~15
    return pos + (32 if hash_appended else 0)


def bundle_at(payload: bytes) -> int | None:
    """Where the front end starts in an update payload; None for an older payload (the
    image alone, its front end inside it)."""
    at = (image_len(payload) + 0xFFF) & ~0xFFF
    return at if at < len(payload) else None


def table_with(table: bytes, label: str, offset: int, size: int) -> bytes:
    """An ESP-IDF partition table binary with one more data entry (subtype 0x99, an
    unknown one nothing opens), its MD5 line recomputed: a board with something of its
    table above 0x700000."""
    entries = []
    for i in range(0, len(table) - 31, 32):
        e = table[i : i + 32]
        if e[:2] != b"\xaa\x50":
            break
        entries.append(e)
    new = (
        b"\xaa\x50"
        + struct.pack("<BBII", 0x01, 0x99, offset, size)
        + label.encode().ljust(16, b"\0")
        + b"\0" * 4
    )
    body = b"".join(entries + [new])
    md5 = b"\xeb\xeb" + b"\xff" * 14 + hashlib.md5(body).digest()
    out = body + md5
    return out + b"\xff" * (max(len(table), 0xC00) - len(out))


@dataclass
class PerfSample:
    """One perf report taken between OTA chunks: where the transfer was, and the frames."""

    offset: int
    overruns: int  # this report's window (reset on each drain: ffi.rs "since-drain")
    dropped: int
    frame_max: int  # cycles, this report's window
    frame_mean: int
    session: int = 0  # which connection (a forced reset starts the next one)
    t: float = 1e9  # seconds since that connection's update resumed
    frames: list[int] = field(default_factory=list, repr=False)  # each frame's cycles


# A forced reset's own reboot (Ethernet bring-up with DHCP, the effect starting, the session
# re-opened) is not the cost of writing the area: reports this soon after a resume, and
# pairs that span a reset, count for neither phase.
RESUME_SETTLE_S = 15.0


@dataclass
class PhaseFrames:
    reports: int = 0
    late: int = 0  # overruns + dropped frames during the phase
    frame_max: int = 0
    frame_mean_max: int = 0
    counts: list[int] = field(default_factory=list, repr=False)  # late frames per report

    def per_report(self) -> float:
        return self.late / self.reports if self.reports else 0.0

    def spread(self) -> float:
        """Sample standard deviation of the late frames per report."""
        n = len(self.counts)
        if n < 2:
            return 0.0
        m = sum(self.counts) / n
        return (sum((c - m) ** 2 for c in self.counts) / (n - 1)) ** 0.5


@dataclass
class Late:
    slot: PhaseFrames = field(default_factory=PhaseFrames)
    area: PhaseFrames = field(default_factory=PhaseFrames)
    # The RESUME_SETTLE_S after each resume (either phase), reported on its own so that
    # leaving it out of slot/area can't hide a slower restart.
    resumed: PhaseFrames = field(default_factory=PhaseFrames)
    slot_samples: list = field(default_factory=list, repr=False)
    area_samples: list = field(default_factory=list, repr=False)


def late_by_phase(samples: list[PerfSample], split: int) -> Late:
    """Late frames per perf report, put in the phase the transfer was in when it was taken:
    writing the slot (offset <= split) or the area. A report's overruns and dropped frames
    are its own window's (the firmware resets them on each drain), so each report counts
    once. Reports within RESUME_SETTLE_S of a resume go to `resumed` instead."""
    out = Late()
    for s in samples:
        if s.session > 0 and s.t < RESUME_SETTLE_S:  # session 0: no reset before it
            ph = out.resumed
        else:
            ph = out.slot if s.offset <= split else out.area
            (out.slot_samples if ph is out.slot else out.area_samples).append(s)
        ph.reports += 1
        ph.late += s.overruns + s.dropped
        ph.counts.append(s.overruns + s.dropped)
        ph.frame_max = max(ph.frame_max, s.frame_max)
        ph.frame_mean_max = max(ph.frame_mean_max, s.frame_mean)
    return out


def late_verdict(late: Late, slack: float = 0.5, ratio: float = 1.25) -> str | None:
    """None when writing the area costs no more late frames than writing the slot (what an
    update does today): per report, within `ratio` of the slot's plus `slack`."""
    if late.slot.reports < 3 or late.area.reports < 3:
        return f"too few perf reports (slot {late.slot.reports}, area {late.area.reports})"
    a, s = late.area.per_report(), late.slot.per_report()
    if a > s * ratio + slack:
        return f"late frames per report while writing the area {a:.2f} > slot {s:.2f}"
    if late.slot.frame_mean_max and late.area.frame_mean_max > late.slot.frame_mean_max * 1.10:
        return (
            f"frame time while writing the area (worst mean {late.area.frame_mean_max} cycles) "
            f"over 10% above the slot's ({late.slot.frame_mean_max})"
        )
    return None


@dataclass
class Frames:
    """Frame times over a set of reports, for idle vs writing the slot vs the area."""

    reports: int
    frames: int
    median: int  # cycles, over every frame
    p99: int
    worst: int
    late: int  # overruns + dropped frames
    over_31ms: int  # frames longer than 31 ms (the frame time at 1024 LEDs per output)

    def __str__(self) -> str:
        return (
            f"{self.reports} reports, {self.frames} frames: median {self.median} p99 {self.p99}"
            f" worst {self.worst} cycles, late {self.late}, over 31 ms {self.over_31ms}"
        )


CYCLES_PER_MS = (
    400_000  # CONFIG_ESP_DEFAULT_CPU_FREQ_MHZ 400 (arduino_esp32 sdkconfig_esp32p4, rev min 3.01)
)


def frames(samples: list[PerfSample]) -> Frames:
    fs = sorted(f for s in samples for f in s.frames)

    def q(p: float) -> int:
        return fs[min(len(fs) - 1, int(p * len(fs)))] if fs else 0

    return Frames(
        len(samples),
        len(fs),
        q(0.5),
        q(0.99),
        fs[-1] if fs else 0,
        sum(s.overruns + s.dropped for s in samples),
        sum(1 for f in fs if f > 31 * CYCLES_PER_MS),
    )


# The late scenario's pass mark, set before its run (coordinator, 2026-12-27): writing the
# area may cost at most as many late frames per report as writing the slot plus the spread
# between the slot's reports, with at least this many reports on each side.
MIN_REPORTS = 20


def late_mark(late: Late) -> str | None:
    """None when the area's late frames per report are within the slot's mean + its spread."""
    if late.slot.reports < MIN_REPORTS or late.area.reports < MIN_REPORTS:
        return f"too few perf reports (slot {late.slot.reports}, area {late.area.reports}; need {MIN_REPORTS})"
    a, s, sd = late.area.per_report(), late.slot.per_report(), late.slot.spread()
    if a > s + sd:
        return f"late frames per report while writing the area {a:.2f} > slot {s:.2f} + spread {sd:.2f}"
    return None


def check_boot(log: str, *, areas: bool, from_slot: bool) -> list[str]:
    """What a boot's log must show: the areas' verdict, where the bundle came from, and the
    C6 up. `from_slot`: the front end is used from after the image (installed by 1.19.x, or
    no areas), else from the area."""
    why = []
    if areas and not AREAS_USABLE.search(log):
        why.append("the areas were not reported usable")
    if not areas and not AREAS_NOT_USABLE.search(log):
        why.append("the areas were not refused")
    if BUNDLE_MISSING.search(log):
        why.append("the P4 found no front end")
    if from_slot and not BUNDLE_IN_SLOT.search(log):
        why.append("the front end was not used from after the image")
    if not from_slot and BUNDLE_IN_SLOT.search(log):
        why.append("the front end came from the slot, not the area")
    if not C6_UP.search(log):
        why.append("the C6 never came up")
    elif C6_NO_COMPARE.search(log):
        why.append("the C6 came up without a front end to compare against")
    return why


def check_old_boot(log: str) -> list[str]:
    """A 1.19.x boot: the C6 up on the front end that image carries."""
    return [] if C6_UP.search(log) else ["the C6 never came up on the older image"]
