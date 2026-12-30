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


# -- mesh_agent_tools: what the agent's tools stand on (design §5) -----------------------
#
# Three DUTs: a is the gateway (the harness's only session, as the agent's), p the
# publisher, s the subscriber. Through a alone: set_topic{values} for s (a cue by hand),
# a driver for p by node (mesh_send{submit_driver}, a blob share), set_topic{publish} for p;
# then each member's records (DEVICE_LOG_MEMBER) read through a tell what runs where.

REC_SIZE = 40  # member_record.rs SIZE
REC_LAYOUT = 1
ORIGIN_CONTROL = 0xFFFF
CAPS = ("imu", "driver", "decks", "topics", "mesh", "p4")
SLOTS = ("deck_a", "deck_b", "driver")
ROLES = ("publishes", "heard", "subscribed")
DRIVER_NAME = "count-pub"
TOPIC = "test/count"


def fnv1a(b: bytes) -> int:
    h = 0x811C9DC5
    for x in b:
        h = ((h ^ x) * 0x01000193) & 0xFFFFFFFF
    return h


def _text(b: bytes) -> str:
    return b.split(b"\0", 1)[0].decode("utf-8", "replace")


def decode_member(data: bytes) -> dict:
    """member_record.rs records as a dict (web/src/net/meshMember.ts decodeMember's shape)."""
    if len(data) % REC_SIZE:
        raise ValueError(f"member records of {len(data)} B")
    out: dict = {
        "name": "",
        "version": "",
        "firmware": 0,
        "leds": 0,
        "caps": [],
        "programs": [],
        "publisher": None,
        "topics": [],
    }
    for o in range(0, len(data), REC_SIZE):
        r = data[o : o + REC_SIZE]
        k = r[0]
        if k == 0:
            out["caps"] = [c for i, c in enumerate(CAPS) if r[1] & (1 << i)]
            out["leds"], out["firmware"] = struct.unpack_from("<HI", r, 2)
            out["name"] = _text(r[8:40])
        elif k == 1:
            out["version"] = _text(r[4:40])
        elif k == 2:
            (h,) = struct.unpack_from("<I", r, 4)
            out["programs"].append(
                {
                    "slot": SLOTS[r[1]] if r[1] < 3 else r[1],
                    "renders": bool(r[2] & 1),
                    "mix": r[3],
                    "hash": h,
                    "id": _text(r[8:40]),
                }
            )
        elif k == 3 and r[1] < 3:
            origin, rate, age, lost, p50 = struct.unpack_from("<HHIHH", r, 4)
            n = min(r[16], 23)
            out["topics"].append(
                {
                    "role": ROLES[r[1]],
                    "width": r[2],
                    "flags": r[3],
                    "origin": origin,
                    "rate_hz": rate / 10.0,
                    "age_ms": None if age == 0xFFFFFFFF else age,
                    "lost": lost,
                    "p50_ms": None if p50 == 0xFFFF else p50,
                    "name": r[17 : 17 + n].decode("utf-8", "replace"),
                }
            )
        elif k == 4:
            hz, sent, refused = struct.unpack_from("<HII", r, 2)
            n = min(r[12], 11)
            out["publisher"] = {
                "mesh": bool(r[1] & 1),
                "fake": bool(r[1] & 2),
                "hz": hz,
                "sent": sent,
                "refused": refused,
                "prefix": r[13 : 13 + n].decode(),
            }
    return out


def topic_row(m: dict, role: str, name: str = TOPIC) -> dict | None:
    return next((t for t in m.get("topics", []) if t["role"] == role and t["name"] == name), None)


@dataclass
class AgentTools:
    """What the run saw: the driver share's answer and each step's records."""

    p_node: int = 0
    driver_hash: int = 0
    driver_answer: str = ""  # p's status in the share's mesh.result
    cue: dict = field(default_factory=dict)  # s's records after set_topic{values}
    gateway: dict = field(default_factory=dict)  # a's own records (node 0) at the end
    p: dict = field(default_factory=dict)  # p's records while publishing
    s: dict = field(default_factory=dict)  # s's records while p publishes
    reads_s: list[float] = field(default_factory=list)  # seconds per member-records read
    resets: dict = field(default_factory=dict)

    def summary(self) -> dict:
        return {k: v for k, v in self.__dict__.items()}


AGE_LIVE_MS = 1000


def agent_tools_verdict(r: AgentTools) -> tuple[str, list[str]]:
    why: list[str] = []
    cue = topic_row(r.cue, "subscribed")
    if not cue:
        why.append(f"s does not report its {TOPIC} subscription: {r.cue.get('topics')}")
    elif cue["origin"] != ORIGIN_CONTROL:
        why.append(f"set_topic values did not reach s (origin {cue['origin']:#x})")
    if r.driver_answer not in ("MESH_MEMBER_OK", "0", ""):
        why.append(f"p answered the driver share {r.driver_answer}")
    drv = next((x for x in r.p.get("programs", []) if x["slot"] == "driver"), None)
    if not drv:
        why.append(f"p's records show no driver: {r.p.get('programs')}")
    elif (drv["id"], drv["hash"]) != (DRIVER_NAME, r.driver_hash):
        why.append(
            f"p's driver is {drv['id']!r} {drv['hash']:#010x}, sent {DRIVER_NAME!r} {r.driver_hash:#010x}"
        )
    if any(x["slot"] == "driver" for x in r.gateway.get("programs", [])):
        why.append("the gateway loaded the driver too (it was not named)")
    pub = r.p.get("publisher") or {}
    if pub.get("hz") != HZ or not pub.get("mesh"):
        why.append(f"p's publish settings did not take: {pub}")
    if not topic_row(r.p, "publishes"):
        why.append(f"p does not report publishing {TOPIC}")
    sub = topic_row(r.s, "subscribed")
    if not sub or sub["origin"] != r.p_node or sub["age_ms"] is None or sub["age_ms"] > AGE_LIVE_MS:
        why.append(f"s's subscription does not follow p: {sub}")
    heard = topic_row(r.s, "heard")
    if not heard or heard["origin"] != r.p_node or heard["rate_hz"] < RATE_MIN_HZ:
        why.append(f"s does not hear p's {TOPIC} at >= {RATE_MIN_HZ} Hz: {heard}")
    if not r.gateway.get("name") or "mesh" not in r.gateway.get("caps", []):
        why.append(f"the gateway's own records: {r.gateway}")
    for label, rs in r.resets.items():
        if rs:
            why.append(f"{label} reset: {rs[:2]}")
    return ("PASS" if not why else "FAIL"), why


def agent_tools_result_line(v: str, r: AgentTools) -> str:
    sub = topic_row(r.s, "subscribed") or {}
    heard = topic_row(r.s, "heard") or {}
    slowest = f"{max(r.reads_s):.2f}" if r.reads_s else "-"
    return (
        f"RESULT mesh_agent_tools verdict={v} driver={r.driver_answer or '-'} "
        f"s_age_ms={sub.get('age_ms')} s_rate_hz={heard.get('rate_hz')} s_lost={heard.get('lost')} "
        f"s_p50_ms={heard.get('p50_ms')} records_read_s_max={slowest}"
    )
