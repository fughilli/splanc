"""Mesh topics on hardware: the pure part (docs/design/mesh-messaging.md §7).

Three rig tests share it:

- mesh_imu_share: DUT a publishes synthetic IMU values (`MESH TOPIC fake on`,
  splanc_mesh::topic::imu::fake_vals: gyro = (seq, seq mod 1000, 1), tap = seq // 20); DUT b's
  effect subscribes with `topic "imu/gyro"`, `topic "imu/tap"`, `topic "imu/gyro" age`.
- mesh_topic_pub: a driver on DUT a exports `test/count` (an fx program publishing); b's
  effect subscribes to it.
- mesh_neighbour: three DUTs; a's topics go one hop (local scope) and then flooded (mesh
  scope): the relay counters tell them apart; b's effect reads `mesh/peers` and
  `mesh/nearest`.

The harness reads the subscriber's uniforms back (get_fx_snapshot SECTION_UNIFORMS) while the
stream runs, and the members' `MESH TOPICS` lines for rate, loss and the mesh-time latency.
Airtime is estimated from the publisher's packets and bytes (design §2.6).
"""

from __future__ import annotations

import re
import struct
from dataclasses import dataclass, field

HZ = 20  # the publisher's default rate (splanc_mesh::topic::DEFAULT_HZ)
AGE_NONE = 1.0e6  # uniform_pool.rs AGE_NONE
AGE_FRESH_S = 0.5  # a live poll: the newest value is younger than this
AGE_STALE_S = 1.0  # after the publisher stops, the subscriber's age passes this
RATE_MIN_HZ = 5.0  # a quarter of the publisher's rate
LAT_P50_MAX_MS = 100
MIN_LIVE_POLLS = 3
LIVE_FRACTION = 0.8

# Airtime model (design §2.6): an acked 6 Mb/s unicast per copy. On-air bytes = payload +
# envelope, link and mesh headers, 802.11 header, CCMP and FCS; fixed time = preamble, SIFS,
# the ACK, DIFS and the mean backoff.
AIR_OVERHEAD_B = 110
AIR_FIXED_US = 175.0
AIR_RATE_BPS = 6_000_000

_KV = re.compile(r"(\w+)=([-\w.,/]+)")


def report_line(lines: list[str], tag: str) -> dict[str, object]:
    """The last line holding `tag` (e.g. "[mesh] topic tx ", "[mesh] topic rx k=0 "): its
    fields, ints where they parse (`from` as hex), else strings."""
    out: dict[str, object] = {}
    for t in lines:
        i = t.find(tag)
        if i < 0:
            continue
        kv: dict[str, object] = {}
        for k, v in _KV.findall(t[i:]):
            try:
                kv[k] = int(v, 16) if k == "from" else int(v)
            except ValueError:
                kv[k] = v
        out = kv
    return out


def rx_from(lines: list[str], origin: int) -> dict[str, object]:
    """The `[mesh] topic rx` line for publisher `origin` (empty if none)."""
    best: dict[str, object] = {}
    for t in lines:
        if "[mesh] topic rx " not in t:
            continue
        kv = report_line([t], "[mesh] topic rx ")
        if kv.get("from") == origin and int(kv.get("n", 0)) > 0:  # type: ignore[arg-type]
            best = kv
    return best


def meshst(lines: list[str]) -> dict[str, object]:
    """The last `[mesh] meshst` line (originated, relayed, ...)."""
    return report_line(lines, "[mesh] meshst ")


def floats(raw: bytes, n: int) -> list[float]:
    """The first n uniform floats from a SECTION_UNIFORMS window (LE f32)."""
    if len(raw) < 4 * n:
        raise ValueError(f"uniform window too short: {len(raw)} B")
    return list(struct.unpack_from(f"<{n}f", raw, 0))


def airtime_pct(packets: int, payload_bytes: int, seconds: float, copies: float) -> float:
    """Share of the channel's time the publisher's stream took (%), all copies counted."""
    if seconds <= 0 or packets <= 0:
        return 0.0
    mean_b = payload_bytes / packets
    per_copy_us = AIR_FIXED_US + (mean_b + AIR_OVERHEAD_B) * 8 * 1e6 / AIR_RATE_BPS
    return 100.0 * packets * copies * per_copy_us / (seconds * 1e6)


# --- mesh_imu_share ---------------------------------------------------------------------

# The probe effect's uniform slots (mesh_imu_probe.fx, declaration order).
IMU_SLOT_GYRO = 0  # vec3: seq, seq % 1000, 1.0
IMU_SLOT_TAP = 3
IMU_SLOT_AGE = 4
IMU_SLOTS = 5


@dataclass
class ImuPoll:
    t: float  # harness monotonic s
    seq: float
    seq_mod: float
    sig: float
    tap: float
    age: float

    @classmethod
    def of(cls, t: float, u: list[float]) -> "ImuPoll":
        g = IMU_SLOT_GYRO
        return cls(t, u[g], u[g + 1], u[g + 2], u[IMU_SLOT_TAP], u[IMU_SLOT_AGE])

    def live(self) -> bool:
        """A synthetic sample, internally consistent, fresh."""
        if self.sig != 1.0 or self.age >= AGE_FRESH_S or self.seq < 0:
            return False
        s = int(self.seq)
        return float(s) == self.seq and self.seq_mod == s % 1000 and self.tap == s // 20

    def key(self) -> float:
        return self.seq


# --- mesh_topic_pub ---------------------------------------------------------------------

# The subscriber probe's slots (mesh_topic_probe.fx): test/count, then its age.
PUB_SLOT_COUNT = 0
PUB_SLOT_AGE = 1
PUB_SLOTS = 2


@dataclass
class CountPoll:
    t: float
    count: float
    age: float

    @classmethod
    def of(cls, t: float, u: list[float]) -> "CountPoll":
        return cls(t, u[PUB_SLOT_COUNT], u[PUB_SLOT_AGE])

    def live(self) -> bool:
        """The driver's counter (a whole number >= 1), fresh."""
        return self.count >= 1 and float(int(self.count)) == self.count and self.age < AGE_FRESH_S

    def key(self) -> float:
        return self.count


@dataclass
class Stream:
    """One subscriber's view of one publisher's stream."""

    baseline: object | None = None
    polls: list = field(default_factory=list)
    after: object | None = None
    tx: dict = field(default_factory=dict)
    rx: dict = field(default_factory=dict)
    seconds: float = 0.0
    copies: float = 1.0
    resets: dict[str, list[str]] = field(default_factory=dict)

    def live(self) -> list:
        return [p for p in self.polls if p.live()]

    def rate_hz(self) -> float:
        return int(self.rx.get("rate_x10", 0)) / 10.0

    def airtime(self) -> float:
        return airtime_pct(
            int(self.tx.get("tx", 0)), int(self.tx.get("bytes", 0)), self.seconds, self.copies
        )

    def summary(self) -> dict:
        lv = self.live()
        return {
            "baseline_age": getattr(self.baseline, "age", None),
            "polls": len(self.polls),
            "live_polls": len(lv),
            "keys_seen": sorted({p.key() for p in lv})[:3] + (["..."] if len(lv) > 3 else []),
            "age_live_max_s": max((p.age for p in lv), default=None),
            "after_age_s": getattr(self.after, "age", None),
            "rate_hz": self.rate_hz(),
            "airtime_pct": round(self.airtime(), 2),
            "rx": self.rx,
            "tx": self.tx,
        }


def stream_verdict(r: Stream, what: str = "values") -> list[str]:
    """The gates every stream test shares."""
    why: list[str] = []
    if r.baseline is None or not r.polls:
        return ["no uniform reads from the subscriber"]
    if r.baseline.age < AGE_NONE / 2:  # type: ignore[union-attr]
        why.append(
            f"subscriber saw {what} before the publisher started (age {r.baseline.age:.3f})"  # type: ignore[union-attr]
        )
    lv = r.live()
    if len(lv) < MIN_LIVE_POLLS or len(lv) < LIVE_FRACTION * len(r.polls):
        bad = [p for p in r.polls if not p.live()][:3]
        why.append(
            f"effect saw fresh {what} in {len(lv)}/{len(r.polls)} reads (first misses: {bad})"
        )
    keys = [p.key() for p in lv]
    if len(set(keys)) < MIN_LIVE_POLLS or any(b < a for a, b in zip(keys, keys[1:])):
        why.append(f"{what} not advancing in the effect: {keys[:8]}")
    if int(r.rx.get("n", 0)) == 0:
        why.append("subscriber counted no packets from the publisher")
    elif r.rate_hz() < RATE_MIN_HZ:
        why.append(f"rate {r.rate_hz():.1f} Hz < {RATE_MIN_HZ}")
    p50 = int(r.rx.get("lat_p50_ms", -1))
    if p50 < 0:
        why.append("no mesh-time latency (unstamped: mesh time not synced?)")
    elif p50 > LAT_P50_MAX_MS:
        why.append(f"median latency {p50} ms > {LAT_P50_MAX_MS}")
    if r.after is None:
        why.append("no read after the publisher stopped")
    elif not (AGE_STALE_S < r.after.age < AGE_NONE / 2):  # type: ignore[union-attr]
        why.append(
            f"age after the publisher stopped: {r.after.age:.3f} s (want > {AGE_STALE_S})"  # type: ignore[union-attr]
        )
    for label, rs in r.resets.items():
        if rs:
            why.append(f"{label} reset: {rs[:2]}")
    return why


def verdict(r: Stream, what: str = "values") -> tuple[str, list[str]]:
    why = stream_verdict(r, what)
    return ("PASS" if not why else "FAIL"), why


def result_line(test: str, v: str, r: Stream) -> str:
    rx = r.rx
    return (
        f"RESULT {test} verdict={v} rate_hz={r.rate_hz():.1f} n={rx.get('n', 0)} "
        f"lost={rx.get('lost', 0)} lat_p50_ms={rx.get('lat_p50_ms', -1)} "
        f"lat_p95_ms={rx.get('lat_p95_ms', -1)} lat_p99_ms={rx.get('lat_p99_ms', -1)} "
        f"lat_max_us={rx.get('lat_max_us', -1)} airtime_pct={r.airtime():.2f} "
        f"live_polls={len(r.live())}/{len(r.polls)}"
    )


# --- mesh_neighbour ---------------------------------------------------------------------

# The probe's slots (mesh_neighbour_probe.fx): mesh/peers, mesh/nearest (vec4), the test
# topic's value and age.
NB_SLOT_PEERS = 0
NB_SLOT_NEAREST = 1
NB_SLOT_VALUE = 5
NB_SLOT_AGE = 6
NB_SLOTS = 7

# Relays are counted per phase and the quiet phase's (background floods: status, topology;
# nothing published) is subtracted, scaled to the phase's length.
# A local-scope packet is never relayed: the extra relays stay under this share of the
# publisher's packets.
LOCAL_RELAY_MAX = 0.1
# A mesh-scope packet is relayed by the other members: at least this share each.
MESH_RELAY_MIN = 0.5


@dataclass
class NbPhase:
    scope: str
    tx: int = 0  # the publisher's packets in the phase
    bytes: int = 0
    seconds: float = 0.0
    relayed: dict[str, int] = field(default_factory=dict)  # per member: relays added
    received: dict[str, int] = field(default_factory=dict)  # per member: packets counted

    def extra_relays(self, label: str, quiet: "NbPhase") -> float:
        """Relays over the quiet phase's background rate."""
        bg = quiet.relayed.get(label, 0) * (self.seconds / quiet.seconds) if quiet.seconds else 0.0
        return self.relayed.get(label, 0) - bg

    def relay_share(self, label: str, quiet: "NbPhase") -> float:
        return self.extra_relays(label, quiet) / self.tx if self.tx else 0.0


@dataclass
class Neighbour:
    members: list[str] = field(default_factory=list)  # the subscribers' labels
    n_nodes: int = 3
    quiet: NbPhase = field(default_factory=lambda: NbPhase("quiet"))
    local: NbPhase = field(default_factory=lambda: NbPhase("local"))
    mesh: NbPhase = field(default_factory=lambda: NbPhase("mesh"))
    peers: float | None = None  # b's mesh/peers
    nearest: list[float] = field(default_factory=list)  # b's mesh/nearest
    value_live: bool = False  # b's effect saw the test topic, fresh
    resets: dict[str, list[str]] = field(default_factory=dict)

    def airtime(self, ph: NbPhase) -> float:
        copies = (self.n_nodes - 1) if ph.scope == "local" else self.n_nodes * (self.n_nodes - 1)
        return airtime_pct(ph.tx, ph.bytes, ph.seconds, copies)

    def summary(self) -> dict:
        return {
            "peers": self.peers,
            "nearest": self.nearest,
            "value_live": self.value_live,
            "quiet": self.quiet.__dict__,
            "local": self.local.__dict__ | {"airtime_pct": round(self.airtime(self.local), 2)},
            "mesh": self.mesh.__dict__ | {"airtime_pct": round(self.airtime(self.mesh), 2)},
        }


def neighbour_verdict(r: Neighbour) -> tuple[str, list[str]]:
    why: list[str] = []
    if r.local.tx < 20 or r.mesh.tx < 20:
        why.append(f"publisher sent too little (local {r.local.tx}, mesh {r.mesh.tx})")
    for m in r.members:
        if r.local.received.get(m, 0) < 0.8 * r.local.tx:
            why.append(f"{m} got {r.local.received.get(m, 0)}/{r.local.tx} one-hop packets")
        if r.local.relay_share(m, r.quiet) > LOCAL_RELAY_MAX:
            why.append(
                f"{m} relayed {r.local.extra_relays(m, r.quiet):.0f} over background during "
                f"{r.local.tx} local-scope packets"
            )
        if r.mesh.relay_share(m, r.quiet) < MESH_RELAY_MIN:
            why.append(
                f"{m} relayed only {r.mesh.extra_relays(m, r.quiet):.0f} over background of "
                f"{r.mesh.tx} mesh-scope packets"
            )
    if r.peers is None:
        why.append("no mesh/peers read")
    elif r.peers != r.n_nodes - 1:
        why.append(f"mesh/peers = {r.peers}, want {r.n_nodes - 1}")
    if len(r.nearest) != 4:
        why.append("no mesh/nearest read")
    if not r.value_live:
        why.append("b's effect never saw the one-hop topic fresh")
    for label, rs in r.resets.items():
        if rs:
            why.append(f"{label} reset: {rs[:2]}")
    return ("PASS" if not why else "FAIL"), why


def neighbour_result_line(v: str, r: Neighbour) -> str:
    d = r.nearest[3] if len(r.nearest) == 4 else None
    return (
        f"RESULT mesh_neighbour verdict={v} peers={r.peers} nearest_m={d} "
        f"quiet_relays={r.quiet.relayed} local_tx={r.local.tx} local_relays={r.local.relayed} "
        f"local_airtime_pct={r.airtime(r.local):.2f} mesh_tx={r.mesh.tx} "
        f"mesh_relays={r.mesh.relayed} mesh_airtime_pct={r.airtime(r.mesh):.2f}"
    )
