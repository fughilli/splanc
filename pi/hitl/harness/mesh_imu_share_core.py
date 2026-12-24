"""mesh_imu_share: the pure part (docs/design/sensor-core.md "Sharing a sensor over the mesh").

DUT a (the "rock") sends synthetic IMU samples (`MESH IMU fake on`: splanc_mesh::sensor::
fake_vals, gyro = (seq, seq mod 1000, 1), tap = seq // 20); DUT b's effect declares
`mesh_imu_gyro`, `mesh_imu_tap`, `mesh_imu_age` and the harness reads them back from b's
uniforms (get_fx_snapshot SECTION_UNIFORMS) while the stream runs, then b's `MESH IMU` line
gives the delivery rate and the mesh-time latency.

Gated (the feature works end to end): b's effect sees fresh synthetic samples (the
signature gyro.z == 1, tap consistent with the same sample's seq, the seq advancing, age
under AGE_FRESH_S), at RATE_MIN_HZ or more, with a median latency under LAT_P50_MAX_MS; once
a stops, b's age grows past AGE_STALE_S (an effect can tell the rock went away); no reset.
Reported, not gated: the latency tail, losses, refusals.
"""

from __future__ import annotations

import re
import struct
from dataclasses import dataclass, field

# The probe effect's uniform slots (mesh_imu_probe.fx, declaration order).
SLOT_GYRO = 0  # vec3: seq, seq % 1000, 1.0
SLOT_TAP = 3
SLOT_AGE = 4
SLOTS = 5

HZ = 20  # the sender's default rate (splanc_mesh::sensor::DEFAULT_HZ)
AGE_NONE = 1.0e6  # uniform_pool.rs MESH_AGE_NONE
AGE_FRESH_S = 0.5  # a live poll: the newest sample is younger than this
AGE_STALE_S = 1.0  # after the rock stops, b's age passes this
RATE_MIN_HZ = 5.0  # a quarter of the sender's rate
LAT_P50_MAX_MS = 100
MIN_LIVE_POLLS = 3
LIVE_FRACTION = 0.8

_KV = re.compile(r"(\w+)=(-?\w+)")


def imu_line(lines: list[str], kind: str) -> dict[str, int]:
    """The last `[mesh] imu <kind> ...` line's integer fields (kind: tx / rx)."""
    out: dict[str, int] = {}
    tag = f"[mesh] imu {kind} "
    for t in lines:
        i = t.find(tag)
        if i < 0:
            continue
        kv = {}
        for k, v in _KV.findall(t[i + len(tag) :]):
            try:
                kv[k] = int(v, 16) if k == "from" else int(v)
            except ValueError:
                pass
        out = kv
    return out


def uniforms(raw: bytes) -> list[float]:
    """The probe's first SLOTS uniform floats from a SECTION_UNIFORMS window (LE f32)."""
    if len(raw) < 4 * SLOTS:
        raise ValueError(f"uniform window too short: {len(raw)} B")
    return list(struct.unpack_from(f"<{SLOTS}f", raw, 0))


@dataclass
class Poll:
    t: float  # harness monotonic s
    seq: float
    seq_mod: float
    sig: float
    tap: float
    age: float

    @classmethod
    def of(cls, t: float, u: list[float]) -> "Poll":
        return cls(t, u[SLOT_GYRO], u[SLOT_GYRO + 1], u[SLOT_GYRO + 2], u[SLOT_TAP], u[SLOT_AGE])

    def live(self) -> bool:
        """A synthetic sample, internally consistent, fresh."""
        if self.sig != 1.0 or self.age >= AGE_FRESH_S or self.seq < 0:
            return False
        s = int(self.seq)
        return float(s) == self.seq and self.seq_mod == s % 1000 and self.tap == s // 20


@dataclass
class Report:
    baseline: Poll | None = None
    polls: list[Poll] = field(default_factory=list)
    after: Poll | None = None
    tx: dict[str, int] = field(default_factory=dict)
    rx: dict[str, int] = field(default_factory=dict)
    seconds: float = 0.0
    resets: dict[str, list[str]] = field(default_factory=dict)

    def live(self) -> list[Poll]:
        return [p for p in self.polls if p.live()]

    def rate_hz(self) -> float:
        return self.rx.get("rate_x10", 0) / 10.0

    def summary(self) -> dict:
        lv = self.live()
        return {
            "baseline_age": self.baseline.age if self.baseline else None,
            "polls": len(self.polls),
            "live_polls": len(lv),
            "seqs_seen": sorted({int(p.seq) for p in lv})[:3] + (["..."] if len(lv) > 3 else []),
            "age_live_max_s": max((p.age for p in lv), default=None),
            "after_age_s": self.after.age if self.after else None,
            "rate_hz": self.rate_hz(),
            "rx": self.rx,
            "tx": self.tx,
        }


def verdict(r: Report) -> tuple[str, list[str]]:
    why: list[str] = []
    if r.baseline is None or not r.polls:
        return "FAIL", ["no uniform reads from the receiver"]
    if r.baseline.age < AGE_NONE / 2:
        why.append(f"receiver saw a sample before the sender started (age {r.baseline.age:.3f})")
    lv = r.live()
    if len(lv) < MIN_LIVE_POLLS or len(lv) < LIVE_FRACTION * len(r.polls):
        bad = [p for p in r.polls if not p.live()][:3]
        why.append(
            f"effect saw fresh samples in {len(lv)}/{len(r.polls)} reads (first misses: {bad})"
        )
    seqs = [p.seq for p in lv]
    if len(set(seqs)) < MIN_LIVE_POLLS or any(b < a for a, b in zip(seqs, seqs[1:])):
        why.append(f"sample seq not advancing in the effect: {seqs[:8]}")
    if r.rx.get("n", 0) == 0:
        why.append("receiver counted no samples")
    elif r.rate_hz() < RATE_MIN_HZ:
        why.append(f"rate {r.rate_hz():.1f} Hz < {RATE_MIN_HZ}")
    p50 = r.rx.get("lat_p50_ms", -1)
    if p50 < 0:
        why.append("no mesh-time latency (unstamped samples: mesh time not synced?)")
    elif p50 > LAT_P50_MAX_MS:
        why.append(f"median latency {p50} ms > {LAT_P50_MAX_MS}")
    if r.after is None:
        why.append("no read after the sender stopped")
    elif not (AGE_STALE_S < r.after.age < AGE_NONE / 2):
        why.append(f"age after the sender stopped: {r.after.age:.3f} s (want > {AGE_STALE_S})")
    for label, rs in r.resets.items():
        if rs:
            why.append(f"{label} reset: {rs[:2]}")
    return ("PASS" if not why else "FAIL"), why


def result_line(v: str, r: Report) -> str:
    rx = r.rx
    return (
        f"RESULT mesh_imu_share verdict={v} rate_hz={r.rate_hz():.1f} n={rx.get('n', 0)} "
        f"lost={rx.get('lost', 0)} lat_p50_ms={rx.get('lat_p50_ms', -1)} "
        f"lat_p95_ms={rx.get('lat_p95_ms', -1)} lat_max_us={rx.get('lat_max_us', -1)} "
        f"live_polls={len(r.live())}/{len(r.polls)}"
    )
