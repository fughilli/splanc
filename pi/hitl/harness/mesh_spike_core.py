"""Pure logic for the mesh M3a spike HITL test (hitl_mesh_spike.py): parse the DUT's
`[mesh] ...` console lines, reduce a scenario to delivery / retry / latency numbers, and
judge them against docs/design/mesh.md §4.4's exit criteria. No I/O, unit-tested.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import date
from itertools import combinations

# §4.4 exit: frames flow both ways in both cases with >= 95 % delivery at one hop.
DELIVERY_MIN = 0.95

# The template's full TX power (0x14) is lossy on the bench, whatever the RSSI. Two rig-2
# runs: c6-71226c's broadcasts reached c6-11f914 at +1..+4 dBm and 43..54 % were lost;
# then (#1036 power sweep, 2026-12-20, BLE adv off, 2 x 200 frames per step) c6-71226c ->
# c6-003f08 delivered 84 / 89 % at 0x14 (-19 dBm, far from any receiver limit) and
# 99-100 % at every step from 0x12 down to 0x04, while c6-003f08's own full-power
# broadcasts the other way delivered 97 / 99 %. The loss follows one board transmitting
# at full power (frames completed by its MAC, never heard), not a hot receiver, so an RSSI
# gate never fires on it. That measures the bench (the board), not the mesh, so a gated
# scenario short at full power is measured again at NEAR_PWR (every short one, any RSSI)
# and judged on that; the full-power result stays in results.json as `<name>.full_pwr`.
NEAR_PWR = 0x0C  # power byte (the sweep's middle step: ~8 dB under the template's 0x14;
# the #1036 sweep delivered 98-100 % both ways there)


@dataclass(frozen=True)
class BadPath:
    """Two boards whose radio path is known to lose frames, whatever the firmware."""

    units: frozenset[str]
    found: date
    expires: date  # the first day the pair is measured again
    evidence: str
    issue: int  # the issue or PR that holds the measurements


# mesh_spike judges the firmware over a sound path, so it does not measure over these.
# An entry needs the control runs that clear both boards, and ends by itself: a rig changes.
KNOWN_BAD_PATHS = (
    BadPath(
        frozenset({"c6-10ffcc", "c6-003f08"}),
        found=date(2026, 12, 27),
        expires=date(2027, 1, 10),
        evidence="c6-10ffcc -> c6-003f08 delivers 49-89 % of broadcasts on the rig AP's channel"
        " (train 1227-485 and 4 direct runs), 96-99 % the other way; the same day c6-10ffcc ->"
        " c6-fa0324 99 %, c6-fa0324 -> c6-003f08 99.5 %, c6-11f914 -> c6-003f08 100 %",
        issue=1899,
    ),
    BadPath(
        frozenset({"c6-11f914", "c6-003f08"}),
        found=date(2026, 12, 27),
        expires=date(2027, 1, 10),
        evidence="c6-003f08 -> c6-11f914 delivers 64-94 % of broadcasts on the idle channel in"
        " all 6 CI runs of the pair since 2026-12-24 (trains 1224-346, 1224-359, 1225-368,"
        " 1225-385, 1227-500 and main), 98-100 % the other way (one run lost that phase); the"
        " same week c6-10ffcc -> c6-11f914 99.5-100 %, c6-fa0324 -> c6-11f914 98-99.5 %,"
        " c6-003f08 -> c6-10ffcc 97.5-99.5 %, c6-003f08 -> c6-fa0324 100 %",
        issue=1909,
    ),
    BadPath(
        frozenset({"c6-10ffcc", "c6-fa0324"}),
        found=date(2026, 12, 30),
        expires=date(2027, 1, 10),
        evidence="86.5-97.5 % of broadcasts on the idle channel, under the limit in both CI"
        " runs of the pair (52514651521, 52719272227) at -57 dBm; 28-30 December"
        " c6-10ffcc / c6-11f914 98.5-100 % in 6 runs, c6-fa0324 / c6-003f08 99.5-100 % in 3",
        issue=2259,
    ),
)


def bad_path(
    units: list[str], today: date, known: tuple[BadPath, ...] = KNOWN_BAD_PATHS
) -> BadPath | None:
    """The entry that rules out measuring between these two units today, if any."""
    pair = frozenset(units)
    return next((p for p in known if p.units == pair and p.found <= today < p.expires), None)


def sound_pair(
    units: dict[str, bool], today: date, known: tuple[BadPath, ...] = KNOWN_BAD_PATHS
) -> list[str] | None:
    """Two of a rig's usable units ({name: free now}) with no known bad path between them:
    the pair with the most free units, else by name. None if the rig has no such pair."""
    pairs = [
        list(p) for p in combinations(sorted(units), 2) if bad_path(list(p), today, known) is None
    ]
    return max(pairs, key=lambda p: sum(units[u] for u in p), default=None)


# The idle (AP-less) phase's channel when the rig's hitl-autochan estimate can't be read:
# the firmware's AP-less mesh default. It is NOT a good bench channel (see
# pick_idle_channel), only the last resort.
IDLE_CHANNEL_FALLBACK = 6
AUTOCHAN_PORT = 8089  # pi/hitl/nix/hitl-autochan.nix: every rig serves GET /state here


def pick_idle_channel(state: dict | None, fallback: int = IDLE_CHANNEL_FALLBACK) -> tuple[int, str]:
    """The idle phase's channel: the least interfered 2.4 GHz channel at THIS rig, read
    from its hitl-autochan GET /state (`estimates[ch].interference.mean`: a time-decayed
    scan index of external BSSes weighted by RSSI and overlap). Returns (channel, why).

    Why not a fixed channel: the idle gate is broadcast without ACK or retry, so any
    collision is a lost frame, and the old fixed channel 6 is the most interfered channel
    at every rig (2026-12-21: ch6 3.8-5.4 vs ch1/ch11 0.3-2.4) and the AP-less channel of
    every mesh DUT in the building. On ch6, idle.bcast_1M_noadv fell short in 13 of 72
    directions over 37 CI attempts (rig-4/rig-5 boards: 92/49/70 %) while the same boards
    associated on their rig's channel (1 or 11) fell short in 3, and rig-1, the least
    interfered at ch6, never did. Ties go to the lower channel; no usable estimate falls
    back to `fallback`."""
    scored = []
    for ch, m in ((state or {}).get("estimates") or {}).items():
        try:
            scored.append((float(m["interference"]["mean"]), int(ch)))
        except (KeyError, TypeError, ValueError):
            continue
    if not scored:
        return fallback, f"no autochan interference estimate; fallback ch{fallback}"
    v, ch = min(scored)
    table = " ".join(f"ch{c}={x:.2f}" for x, c in sorted(scored, key=lambda t: t[1]))
    return ch, f"least interfered at this rig (autochan: {table})"


_KV = re.compile(r"(\w+)=(\S+)")
_HEX = re.compile(r"^[0-9a-f]+$")


def split_lines(line: str) -> list[str]:
    """One console line as the mesh lines it holds. The C6 console sometimes loses the end of
    a line longer than 256 bytes, newline included, and the next line then follows in its
    place: `[mesh] rx tag=59 ... ia_n=199[mesh] got tag=59 ...`. Those are two lines."""
    starts = [m.start() for m in re.finditer(r"\[mesh\] ", line)]
    if len(starts) < 2:
        return [line]
    return [line[a:b] for a, b in zip([0, *starts[1:]], [*starts[1:], len(line)])]


def parse_line(line: str) -> tuple[str, dict[str, str]] | None:
    """`[mesh] rx tag=1 frames=10 ...` -> ("rx", {"tag": "1", ...}); None if not a mesh
    line. A trailing bare hex word (the rxv dump) is returned under "hex"."""
    i = line.find("[mesh] ")
    if i < 0:
        return None
    rest = line[i + 7 :].strip()
    if not rest:
        return None
    kind, _, body = rest.partition(" ")
    kv = dict(_KV.findall(body))
    last = body.rsplit(" ", 1)[-1] if body else ""
    if kind == "rxv" and _HEX.match(last):
        kv["hex"] = last
    return kind, kv


# `MESH DISCOVER [on|off]`'s answer (mesh_glue.h): `[mesh] discovery on (listening)`. Not the
# boot line `[mesh] discovery: in no mesh (boot); ...` (a colon after the word).
DISCOVERY_ANSWER = r"\[mesh\] discovery (?:on|off)(?: \(listening\))?\s*$"
_DISCOVERY = re.compile(r"\[mesh\] discovery (on|off)( \(listening\))?\s*$")


def discovery_state(line: str) -> dict[str, bool] | None:
    """`[mesh] discovery on (listening)` -> {"on": True, "listening": True}; None otherwise.

    Open-mesh discovery (#721, docs/design/mesh.md §7.3a): a fixture in no mesh turns its
    mesh on at every boot only to listen for an open mesh (heap permitting), so a freshly
    booted DUT answers `on (listening)` and its `MESH ON` is `ok on (already)`. `MESH
    DISCOVER off` stops it (a listener's mesh goes off) until the next boot."""
    m = _DISCOVERY.search(line)
    if not m:
        return None
    return {"on": m.group(1) == "on", "listening": bool(m.group(2))}


def triple(v: str) -> tuple[int, int, int]:
    """'a/b/c' -> (a, b, c)."""
    a, b, c = (int(x) for x in v.split("/"))
    return a, b, c


RATE_NAMES = ["1", "2", "5.5", "11", "6", "9", "12", "18", "24", "36", "48", "54", "?"]


def rate_hist(v: str) -> dict[str, int]:
    """The rx line's `rates=` field (13 counts, `|`-grouped) as {Mb/s name: count}, non-zero."""
    counts = [int(x) for x in v.replace("|", ",").split(",")]
    return {RATE_NAMES[i]: c for i, c in enumerate(counts) if c}


@dataclass
class RxStat:
    tag: int
    src: str
    frames: int
    uniq: int
    retry_bit: int
    rssi_min: int
    rssi_avg: int
    rssi_max: int
    nf: int
    rates: dict[str, int]
    ch_ok: int
    ch_bad: int
    len_ok: int
    len_bad: int
    ts_lag_min: int | None  # from here to ia_err_max: None when the console lost the line's end
    ts_lag_max: int | None
    ia_n: int | None
    ia_err_avg: int | None
    ia_err_max: int | None
    env_dup: int = 0  # copies the envelope's replay window dropped (MAC retries)
    env_badmic: int = 0

    @classmethod
    def from_kv(cls, kv: dict[str, str]) -> "RxStat":
        """KeyError unless every count up to `len_bad` is whole: all a delivery gate needs. A
        lost end (split_lines) costs only the timing fields. The last field of a cut line may
        itself be cut (19 of 199), so a field counts only if a later one is there too."""
        kv["rxst_bad"]  # noqa: B018 - len_bad is whole
        whole = "ia_err_max" in kv
        lo, avg, hi = triple(kv["rssi"])
        lag_lo, lag_hi = (int(x) for x in kv["ts_lag"].split("/")) if "ia_n" in kv else (None, None)
        return cls(
            tag=int(kv["tag"]),
            src=kv["src"],
            frames=int(kv["frames"]),
            uniq=int(kv["uniq"]),
            retry_bit=int(kv["retry_bit"]),
            rssi_min=lo,
            rssi_avg=avg,
            rssi_max=hi,
            nf=int(kv["nf"]),
            rates=rate_hist(kv["rates"]),
            ch_ok=int(kv["ch_ok"]),
            ch_bad=int(kv["ch_bad"]),
            len_ok=int(kv["len_ok"]),
            len_bad=int(kv["len_bad"]),
            ts_lag_min=lag_lo,
            ts_lag_max=lag_hi,
            ia_n=int(kv["ia_n"]) if whole else None,
            ia_err_avg=int(kv["ia_err_avg"]) if whole else None,
            ia_err_max=int(kv["ia_err_max"]) if whole else None,
            env_dup=int(kv.get("env_dup", 0)),
            env_badmic=int(kv.get("env_badmic", 0)),
        )


@dataclass
class TxStat:
    tag: int
    rate: int
    ack: bool
    tries: int
    frames: int
    attempts: int
    confirmed: int
    failed: int
    nocompl: int
    compl_us: tuple[int, int, int]
    pongs: int
    hist: list[int]  # frames confirmed after 1..8 attempts
    st_ok: int
    st_ack_timeout: int
    st_other: int

    @classmethod
    def from_kv(cls, kv: dict[str, str]) -> "TxStat":
        return cls(
            tag=int(kv["tag"]),
            rate=int(kv["rate"]),
            ack=kv["ack"] == "1",
            tries=int(kv["tries"]),
            frames=int(kv["frames"]),
            attempts=int(kv["attempts"]),
            confirmed=int(kv["confirmed"]),
            failed=int(kv["failed"]),
            nocompl=int(kv["nocompl"]),
            compl_us=triple(kv["compl_us"]),
            pongs=int(kv["pongs"]),
            hist=[int(x) for x in kv["hist"].split(",")],
            st_ok=int(kv["st0"]),
            st_ack_timeout=int(kv["st5"]),
            st_other=int(kv["stx"]),
        )

    @property
    def retried(self) -> int:
        """Frames that needed more than one attempt and were then confirmed."""
        return sum(self.hist[1:])


def lost_seqs(bits_hex: str, n: int) -> list[int]:
    """Probe seqs in 0..n the receiver's `got` bitmap (LSB-first per byte) lacks."""
    b = bytes.fromhex(bits_hex)
    return [i for i in range(min(n, len(b) * 8)) if not b[i // 8] >> (i % 8) & 1]


def percentile(xs: list[float], p: float) -> float:
    if not xs:
        return float("nan")
    s = sorted(xs)
    k = (len(s) - 1) * p / 100.0
    i = int(k)
    j = min(i + 1, len(s) - 1)
    return s[i] + (s[j] - s[i]) * (k - i)


@dataclass
class Scenario:
    """One measured transmit job: what the sender did, what the receiver saw."""

    name: str
    sent: int
    tx: TxStat | None
    rx: RxStat | None
    rtts_us: list[int] = field(default_factory=list)
    turns_us: list[int] = field(default_factory=list)
    lost: list[int] | None = None  # probe seqs (< 256) the receiver never accepted

    @property
    def delivered(self) -> int:
        if self.rtts_us:  # ping: a pong back is a delivered round trip
            return len(self.rtts_us)
        return self.rx.uniq if self.rx else 0

    @property
    def delivery(self) -> float:
        return self.delivered / self.sent if self.sent else 0.0

    def latency_ms(self) -> dict[str, float]:
        r = [x / 1000.0 for x in self.rtts_us]
        one_way = [(a - b) / 2000.0 for a, b in zip(self.rtts_us, self.turns_us)]
        return {
            "rtt_p50": percentile(r, 50),
            "rtt_p90": percentile(r, 90),
            "rtt_max": max(r) if r else float("nan"),
            "air_p50": percentile(one_way, 50),
        }

    def row(self) -> dict:
        d = {
            "scenario": self.name,
            "sent": self.sent,
            "delivered": self.delivered,
            "delivery": round(self.delivery, 4),
        }
        if self.rx:
            d.update(
                rssi=f"{self.rx.rssi_min}/{self.rx.rssi_avg}/{self.rx.rssi_max}",
                rx_rates=self.rx.rates,
                retry_bit=self.rx.retry_bit,
                frames_on_air=self.rx.frames,
            )
        if self.tx:
            d.update(
                attempts=self.tx.attempts,
                confirmed=self.tx.confirmed,
                retried=self.tx.retried,
                ack_timeouts=self.tx.st_ack_timeout,
                nocompl=self.tx.nocompl,
            )
        if self.rtts_us:
            d.update({k: round(v, 2) for k, v in self.latency_ms().items()})
        if self.lost is not None:
            d["lost_seqs"] = self.lost
        return d


def retries_proven(ghost: Scenario) -> bool:
    """Unicast to a MAC nobody answers: the sender must time out every attempt and the
    overhearing receiver must see each MPDU `tries` times, the copies after the first with
    the Retry bit."""
    tx, rx = ghost.tx, ghost.rx
    if not tx or not rx or tx.tries < 2:
        return False
    return (
        tx.confirmed == 0
        and tx.st_ack_timeout >= tx.frames
        and rx.uniq > 0
        and rx.frames >= rx.uniq * (tx.tries - 1)
        and rx.retry_bit >= rx.uniq * (tx.tries - 2)
    )


def timestamp_found(
    rx: RxStat | None, max_ia_err_us: int = 5000, max_lag_spread_us: int = 50_000
) -> bool:
    """The RX-vector timestamp is a µs clock stamped at reception: consecutive probes' Δts
    at the receiver match the sender's Δt (its software stamp before TX) within MAC
    contention jitter, and it sits a constant offset behind the receiver's esp_timer (the
    reap lag only spreads by how long a frame waited in the ring).

    The sender stamps before channel access, so the error is CSMA backoff: ~35 µs on a
    quiet channel, 2.7-3.8 ms average on a rig whose AP and other meshes share it (CI).
    A stamp that isn't the radio's is off by tens of ms; 5 ms keeps the two apart."""
    return bool(
        rx
        and rx.ia_n is not None
        and rx.ia_err_avg is not None
        and rx.ts_lag_min is not None
        and rx.ts_lag_max is not None
        and rx.ia_n >= 10
        and rx.ia_err_avg <= max_ia_err_us
        and 0 <= rx.ts_lag_max - rx.ts_lag_min < max_lag_spread_us
    )


def full_power_short(s: Scenario) -> bool:
    """Heard, but short of DELIVERY_MIN at the template's full power: re-measure at
    NEAR_PWR before judging it (the bench's full-power loss, see NEAR_PWR). Nothing heard
    at all is not a power problem and is judged as is."""
    return s.rx is not None and s.delivery < DELIVERY_MIN


def verdict(scenarios: dict[str, Scenario], required: list[str]) -> tuple[bool, list[str]]:
    """PASS iff every required scenario reached DELIVERY_MIN. Returns (ok, reasons)."""
    why = []
    for name in required:
        s = scenarios.get(name)
        if s is None:
            why.append(f"{name}: not measured")
        elif s.delivery < DELIVERY_MIN:
            why.append(f"{name}: delivery {s.delivery:.1%} < {DELIVERY_MIN:.0%}")
    return not why, why
