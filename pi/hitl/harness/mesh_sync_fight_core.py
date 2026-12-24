"""Pure analysis for `mesh_sync_fight` (hitl_mesh_sync_fight.py): mesh clock agreement,
effect phase, clock disturbances and control fights, measured from what the members print,
never from the time error a member reports about itself (`timeErrUs` is a floored estimate,
#1424).

Observables, per member, from its reservation's serial capture. Each capture line starts
with the rig host's UTC time of day (`HH:MM:SS.mmmZ `). Every reservation of one rig is
stamped by that one host clock, so the stamps compare across members to about a
millisecond plus the console's own latency. On a P4 + C6 member, the C6 front end's lines
come through the P4's console with a `[c6] ` prefix; the P4's own lines have none.

- `[mt] ap tsf= rx= mesh= st=`: the rig AP's beacon, which every member hears at the same
  instant, with this member's mesh time then (mesh_ffi.rs `ap_beacon`, once per AP-TSF
  second). For two members, `mesh - tsf` differs by exactly their mesh-time disagreement.
  On the show epoch's time base, effect `time` is mesh time minus the epoch, rounded to the
  millisecond (mesh_ffi.rs `tb_sync`, ffi.rs `lm_fx_clock`), so this is also the effect
  time agreement of the C6s. **The fine oracle** (microseconds).
- `[fx] t=<effect time>` once a second from the renderer (main.cpp), host-stamped: for each
  member `t - stamp` is constant while its effect time follows the shared time base. A jump
  in it is a phase pop; its spread across members is the end-to-end phase error, including
  a P4's own render clock. **The coarse oracle** (milliseconds: the stamp's console latency
  and the line's 10 ms print resolution, averaged over many lines).
- The integrator: the soak effect keeps `shared state float acc` (acc += dt every frame)
  and `state float tt` (= time). Read from the VM (get_fx_snapshot, section STATE),
  `tt - acc` is the time-base time at which `acc` started: constant while the effect is
  not reloaded, and the same on every member that loaded it on the same frame or got its
  state restored by a catch-up. A jump is a reload that the lights show.
- `[mt] step <d> us`, `[mt] state <s>`, `[mt] st ... steps= slewed=`: steps and slews.
- Loads: `[mesh] fx applied` (a shared effect on its frame), `[mesh] scene apply ...
  catch_up=1 skipped=0 ok=1` (a catch-up that loaded), `... kept the local look` (one that
  did not), `[fs] wrote /lfs/fx.pb` (any persisted load). `[ft] ... fps=` falling back to
  the autoscaler's start rung (30) is the fps-target reset every effect load does.
"""

from __future__ import annotations

import math
import re
import statistics
from dataclasses import dataclass, field

# --------------------------------------------------------------------------------------
# Gates. Each is chosen from measured hardware data; the evidence is in the PR and in the
# comment next to it. Change one only with new data.
# --------------------------------------------------------------------------------------

# Rig-4 data (three C6 players + a P4 + C6 at 1620 LEDs), runs 2 and 5, every phase:
#   mesh-time agreement max 18-90 us (p95 <= 49 us; 90 us once in the 30 min soak, n=1801);
#   effect phase 12-14 ms, of which ~11 ms is the P4's UART console vs the C6s' USB (the
#   C6s alone agree within 3 ms);
#   integrator spread 0-4 ms after any catch-up; 37 ms (run 2) and 56 ms (run 5) after the
#   first share onto idle lamps (see INTEGRATOR_TOL_S);
#   re-convergence: C6 reboot 22-23 s, P4 reboot 30 s, radio off 30 s: 20-21 s,
#   split (60 s off): C6 20 s, P4 31 s.

# Mesh-time agreement (fine oracle): the largest spread of `mesh - tsf` across the
# synced members at one AP beacon second. Worst seen 90 us.
AGREE_GATE_US = 250
# End-to-end effect phase (coarse oracle): the spread across members of each member's
# envelope of `t - stamp` over a window. Includes the console latency difference (a P4's
# UART console vs a C6's USB console, ~11 ms). Worst seen 14 ms.
FX_PHASE_GATE_MS = 25.0
# A step of one member's effect-time envelope (fx_envelope: the max of `t - stamp` over a
# block of lines) between consecutive blocks larger than this is a phase pop. None seen
# with prompt capture stamps (run 5).
FX_POP_S = 0.05
# The integrator: `tt - acc` moving by more than this is a reload; its spread across
# members larger than this is an integrator phase error. A bit over one 80 fps frame
# (12.5 ms): a shared load lands on one grid frame everywhere. The first share onto idle
# lamps exceeds it (37-56 ms, a firmware finding): the load waits for each lamp's next
# idle-cadence frame and its first dt is that frame's period, so integrating effects start
# up to an idle frame apart until a catch-up restores one snapshot everywhere.
INTEGRATOR_TOL_S = 0.015
# A member counts as re-converged once its clock offset to the others' median is within
# AGREE_GATE_US for this many consecutive AP seconds.
RECONVERGE_HOLD = 3
# Re-convergence bounds (s), from the disturbance (the harness's reset / MESH ON) to the
# first of RECONVERGE_HOLD in-gate seconds: about twice the worst seen.
RECONVERGE_S = {
    "reboot": 60.0,  # worst seen 30 s (P4): boot, Wi-Fi, mesh search, join, sync
    "rf": 40.0,  # worst seen 21 s
    "split": 60.0,  # worst seen 31 s (P4)
    "gateway": 0.0,  # no member leaves sync at all
}
# mesh time steps only for an error over timesync::STEP_US (50 ms); a synced member that
# was not disturbed never should. A step a disturbed member takes while it rejoins is
# allowed (one), never after it re-converged.
STEP_ALLOWED_REJOIN = 1
# The autoscaler's start rung (firmware/fps DEFAULT_FPS): every effect load resets to it.
FPS_START = 30
FPS_SETTLED = 45

# --------------------------------------------------------------------------------------
# Parsing
# --------------------------------------------------------------------------------------

_STAMP = re.compile(r"^(\d\d):(\d\d):(\d\d)\.(\d{3})Z (.*)$")
_KV = re.compile(r"(\w+)=(-?\d+)")
_AP = re.compile(r"\[mt\] ap tsf=(\d+) rx=(-?\d+) .*?mesh=(-?\d+) st=(\w+)")
_STEP = re.compile(r"\[mt\] step (-?\d+) us")
_STATE = re.compile(r"\[mt\] state (\w+)")
_ST = re.compile(r"\[mt\] st (\w+) (.*)")
_FXT = re.compile(r"\[fx\] t=(-?\d+(?:\.\d+)?) frame=(\d+)")
_FPS = re.compile(r"\[ft\] .*?fps=(\d+)")
_TB = re.compile(r"\[mt\] timebase gen=(\d+) origin=([0-9a-f]+)")
_FX_APPLIED = re.compile(r"\[mesh\] fx applied us=(-?\d+) k=(-?\d+)")
_CATCHUP_APPLIED = re.compile(
    r"\[mesh\] scene apply op=([0-9a-f]+) staged=\S+ late=\S+ catch_up=1 skipped=0 ok=1"
)
_KEPT = re.compile(r"\[mesh\] scene apply op=[0-9a-f]+ catch_up=1 kept the local look")
_FXPB = re.compile(r"\[fs\] wrote /lfs/fx\.pb")
_BOOT = re.compile(r"ESP-ROM:|^rst:0x|\brst:0x[0-9a-f]+ \(")
DAY = 86_400.0


@dataclass(frozen=True)
class Ev:
    """One serial line: its capture time (s), which chip printed it, the text."""

    t: float
    src: str  # "main": the member's renderer (a C6 player, or a P4); "c6": a P4's front end
    text: str


def parse_capture(text: str, t0: float | None = None, ref: float | None = None) -> list[Ev]:
    """Lines of a serial capture `HH:MM:SS.mmmZ <line>`, in order. Unstamped lines are
    dropped. With `ref` (the harness clock's time scale, Clock.stamp(), when the text was
    pulled) each line takes the day nearest it: every unit's lines land on one scale,
    whenever its capture started (run 7: the gateway's began before midnight, the members'
    after, and unwrapping each capture on its own put them a day apart). Without `ref`,
    times unwrap across midnight from `t0` (the time the previous chunk ended)."""
    out: list[Ev] = []
    last = t0
    day = 0.0 if t0 is None else math.floor(t0 / DAY) * DAY
    for raw in text.splitlines():
        m = _STAMP.match(raw.strip("\r"))
        if not m:
            continue
        h, mi, s, ms, body = m.groups()
        sod = int(h) * 3600 + int(mi) * 60 + int(s) + int(ms) / 1000
        if ref is not None:
            t = sod + round((ref - sod) / DAY) * DAY
        else:
            t = day + sod
            if last is not None and t < last - DAY / 2:
                day += DAY
                t += DAY
        last = t
        src = "main"
        if body.startswith("[c6] "):
            src, body = "c6", body[5:]
        out.append(Ev(t, src, body))
    return out


def fmt_stamp(t: float) -> str:
    """A capture stamp for time `t` (the inverse of parse_capture's)."""
    s = t % DAY
    h, rem = divmod(int(s), 3600)
    m, sec = divmod(rem, 60)
    return f"{h:02d}:{m:02d}:{sec:02d}.{int(round((s % 1) * 1000)) % 1000:03d}Z"


def fmt_line(e: Ev) -> str:
    return f"{fmt_stamp(e.t)} {'[c6] ' if e.src == 'c6' else ''}{e.text}"


@dataclass(frozen=True)
class Ap:
    t: float
    tsf: int
    mesh: int
    st: str

    @property
    def sec(self) -> int:
        return self.tsf // 1_000_000

    @property
    def off(self) -> int:
        return self.mesh - self.tsf


def ap_samples(evs: list[Ev]) -> list[Ap]:
    """Every `[mt] ap` line (whichever chip runs this member's mesh: on a P4 member, its C6)."""
    out = []
    for e in evs:
        m = _AP.search(e.text)
        if m:
            out.append(Ap(e.t, int(m[1]), int(m[3]), m[4]))
    return out


def steps(evs: list[Ev]) -> list[tuple[float, int]]:
    return [(e.t, int(m[1])) for e in evs if (m := _STEP.search(e.text))]


_WALL = re.compile(r"\[mt\] clock taken gen=(\d+) origin=([0-9a-f]+)")


def wall_takes(evs: list[Ev]) -> list[tuple[float, int, str]]:
    """A member's `[mt] clock taken` lines: (stamp, gen, origin). mesh_ffi.rs logs the first
    record from a sender and any gen that is not the next one, so two gateways whose
    records alternate log every record."""
    return [(e.t, int(m[1]), m[2]) for e in evs if (m := _WALL.search(e.text))]


def wall_flips(takes: list[tuple[float, int, str]]) -> int:
    """How often the record in force changed origin."""
    return sum(1 for a, b in zip(takes, takes[1:]) if a[2] != b[2])


def states(evs: list[Ev]) -> list[tuple[float, str]]:
    return [(e.t, m[1]) for e in evs if (m := _STATE.search(e.text))]


def st_lines(evs: list[Ev]) -> list[tuple[float, str, dict[str, int]]]:
    return [
        (e.t, m[1], {k: int(v) for k, v in _KV.findall(m[2])})
        for e in evs
        if (m := _ST.search(e.text))
    ]


def slews(evs: list[Ev]) -> tuple[int, int]:
    """(µs slewed, steps) over the window, from the periodic `[mt] st` counters (they are
    cumulative per boot: a drop is a reboot, and the counting restarts)."""
    slewed = stepped = 0
    prev = None
    for _, _, kv in st_lines(evs):
        cur = (kv.get("slewed", 0), kv.get("steps", 0))
        if prev is not None and cur[0] >= prev[0] and cur[1] >= prev[1]:
            slewed += cur[0] - prev[0]
            stepped += cur[1] - prev[1]
        prev = cur
    return slewed, stepped


def renderer(evs: list[Ev]) -> list[Ev]:
    """The lines of the chip that renders: on a P4 member its own, on a C6 player all."""
    return [e for e in evs if e.src == "main"]


def fx_times(evs: list[Ev]) -> list[tuple[float, float]]:
    """(stamp, effect time) of the renderer's `[fx] t=` lines."""
    return [(e.t, float(m[1])) for e in renderer(evs) if (m := _FXT.search(e.text))]


def fps_series(evs: list[Ev]) -> list[tuple[float, int]]:
    return [(e.t, int(m[1])) for e in renderer(evs) if (m := _FPS.search(e.text))]


def boots(evs: list[Ev]) -> list[float]:
    return [e.t for e in evs if _BOOT.search(e.text)]


def timebases(evs: list[Ev]) -> list[tuple[float, int, str]]:
    return [(e.t, int(m[1]), m[2]) for e in evs if (m := _TB.search(e.text))]


@dataclass
class Loads:
    """Effect loads seen on one member's console in a window."""

    mesh_applied: list[float] = field(default_factory=list)
    catch_up: list[float] = field(default_factory=list)
    kept: list[float] = field(default_factory=list)
    fxpb_writes: list[float] = field(default_factory=list)
    fps_resets: list[float] = field(default_factory=list)

    @property
    def loads(self) -> int:
        """Loads the lights show: shared effects applied and catch-ups that loaded (a
        persisted local load writes fx.pb; the harness counts its own separately)."""
        return len(self.mesh_applied) + len(self.catch_up)

    def summary(self) -> str:
        return (
            f"mesh_applied={len(self.mesh_applied)} catch_up_loaded={len(self.catch_up)} "
            f"kept_local={len(self.kept)} fx.pb_writes={len(self.fxpb_writes)} "
            f"fps_resets={len(self.fps_resets)}"
        )


def loads(evs: list[Ev]) -> Loads:
    out = Loads()
    for e in evs:
        if _FX_APPLIED.search(e.text):
            out.mesh_applied.append(e.t)
        elif _CATCHUP_APPLIED.search(e.text):
            out.catch_up.append(e.t)
        elif _KEPT.search(e.text):
            out.kept.append(e.t)
        elif _FXPB.search(e.text):
            out.fxpb_writes.append(e.t)
    out.fps_resets = fps_resets(fps_series(evs))
    return out


def fps_resets(series: list[tuple[float, int]]) -> list[float]:
    """Times the renderer's rate fell back to the autoscaler's start rung from a settled
    rate: what every effect load does (FpsController::reset), until #1424's load counter."""
    out = []
    prev = None
    for t, fps in series:
        if prev is not None and prev >= FPS_SETTLED and fps <= FPS_START:
            out.append(t)
        prev = fps
    return out


# --------------------------------------------------------------------------------------
# Clock agreement (fine oracle)
# --------------------------------------------------------------------------------------


def by_second(aps: dict[str, list[Ap]], synced_only: bool = True) -> dict[int, dict[str, Ap]]:
    """{AP second: {member: its sample}}. A member logs the first beacon it hears in each
    AP-TSF second; two members may log different beacons of one second, which is why the
    comparison is of `mesh - tsf` (the AP and mesh clocks drift apart by ppm: microseconds
    a second at most)."""
    out: dict[int, dict[str, Ap]] = {}
    for node, xs in aps.items():
        for a in xs:
            if synced_only and a.st != "synced":
                continue
            out.setdefault(a.sec, {})[node] = a
    return out


@dataclass
class Spread:
    n: int
    p50: float
    p95: float
    max: float

    def __str__(self) -> str:
        return f"n={self.n} p50={self.p50:.0f} p95={self.p95:.0f} max={self.max:.0f}"


def stats(xs: list[float]) -> Spread:
    if not xs:
        return Spread(0, math.nan, math.nan, math.nan)
    s = sorted(xs)
    return Spread(
        len(s),
        statistics.median(s),
        s[min(len(s) - 1, int(math.ceil(0.95 * len(s))) - 1)],
        s[-1],
    )


def agreement(
    table: dict[int, dict[str, Ap]], nodes: list[str], t_from: float = -math.inf
) -> list[tuple[int, float]]:
    """(AP second, spread of `mesh - tsf` in µs) over the seconds every one of `nodes` has a
    synced sample (at or after `t_from`)."""
    out = []
    for sec in sorted(table):
        row = table[sec]
        if all(n in row for n in nodes) and min(row[n].t for n in nodes) >= t_from:
            offs = [row[n].off for n in nodes]
            out.append((sec, float(max(offs) - min(offs))))
    return out


def rel_offset(table: dict[int, dict[str, Ap]], node: str, refs: list[str]):
    """(stamp, node's `mesh - tsf` minus the refs' median) per second where it and at least
    one ref are synced."""
    out = []
    for sec in sorted(table):
        row = table[sec]
        r = [row[x].off for x in refs if x in row]
        if node in row and r:
            out.append((row[node].t, row[node].off - statistics.median(r)))
    return out


# Two synced samples further apart than this are not consecutive: the member was down,
# unsynced or off the mesh in between (or missed beacons), so a run restarts.
RUN_GAP_S = 2.5


def reconverge(
    rel: list[tuple[float, float]],
    t0: float,
    gate_us: float = AGREE_GATE_US,
    hold: int = RECONVERGE_HOLD,
) -> float | None:
    """Seconds from `t0` to the first of `hold` consecutive in-gate samples after it. A
    gap (no synced sample for RUN_GAP_S) breaks a run: a sample taken before a reboot took
    effect must not count towards the member's re-convergence."""
    run = 0
    first = prev = None
    for t, d in rel:
        if t < t0:
            continue
        if prev is not None and t - prev > RUN_GAP_S:
            run = 0
        prev = t
        if abs(d) <= gate_us:
            run += 1
            if run == 1:
                first = t
            if run >= hold:
                return first - t0
        else:
            run = 0
    return None


# --------------------------------------------------------------------------------------
# Effect phase (coarse oracle) and pops
# --------------------------------------------------------------------------------------

# The capture stamps a line when its read returns (serial_capture: read(4096) with a 0.2 s
# timeout), so every stamp is 0..~200 ms LATE, never early. `t - stamp` is therefore
# low by that latency; its maximum over a block of lines (the lines that happened to be
# stamped promptly) is the effect-time offset to within a few ms. Pops and phase are
# judged on those block maxima, never on single lines.
FX_BLOCK = 15


def fx_offsets(fxt: list[tuple[float, float]]) -> list[tuple[float, float]]:
    """(stamp, effect time - stamp) per line."""
    return [(t, x - t) for t, x in fxt]


def fx_envelope(fxt: list[tuple[float, float]], block: int = FX_BLOCK):
    """(stamp of the block's last line, max of `t - stamp`) per block of `block`
    consecutive lines (a trailing partial block of at least half a block counts)."""
    offs = fx_offsets(fxt)
    out = []
    for i in range(0, len(offs), block):
        b = offs[i : i + block]
        if len(b) >= max(3, block // 2):
            out.append((b[-1][0], max(o for _, o in b)))
    return out


def fx_pops(
    fxt: list[tuple[float, float]],
    tol_s: float = FX_POP_S,
    cut: list[float] = (),
    block: int = FX_BLOCK,
):
    """Steps of the effect time's envelope between consecutive blocks larger than
    `tol_s`: (stamp, step s). Blocks are cut at each of `cut` (a reboot the harness
    caused): a step across one is not a pop."""
    out = []
    segs: list[list[tuple[float, float]]] = [[]]
    for t, x in fxt:
        if segs[-1] and any(segs[-1][-1][0] <= c <= t for c in cut):
            segs.append([])
        segs[-1].append((t, x))
    for seg in segs:
        env = fx_envelope(seg, block)
        for (_, a), (tb, b) in zip(env, env[1:]):
            if abs(b - a) > tol_s:
                out.append((tb, b - a))
    return out


def fx_phase(
    by_node: dict[str, list[tuple[float, float]]],
    t_from: float,
    t_to: float,
    block: int = FX_BLOCK,
):
    """{member: its effect-time offset (s): the max of `t - stamp` over [t_from, t_to]}
    and the spread across members in ms (nan with fewer than two members). The max over
    the whole window is the envelope: the promptest-stamped line of each member."""
    off = {}
    for node, fxt in by_node.items():
        xs = [o for t, o in fx_offsets(fxt) if t_from <= t <= t_to]
        if len(xs) >= block:
            off[node] = max(xs)
    if len(off) < 2:
        return off, math.nan
    return off, (max(off.values()) - min(off.values())) * 1000.0


# --------------------------------------------------------------------------------------
# The integrator (reloads and shared-state phase)
# --------------------------------------------------------------------------------------

ACC_WRAP = 3600.0  # the soak effect wraps acc here (bounded state, constitution 3.2)


@dataclass(frozen=True)
class Integ:
    t: float  # when the harness read it (harness clock)
    tt: float  # the effect's `time` on that frame
    acc: float  # its integrated dt

    @property
    def start(self) -> float:
        """The time-base time at which acc was 0 (mod ACC_WRAP)."""
        return (self.tt - self.acc) % ACC_WRAP


def circ(a: float, b: float, wrap: float = ACC_WRAP) -> float:
    """a - b on a circle of `wrap`, in (-wrap/2, wrap/2]."""
    d = (a - b) % wrap
    return d - wrap if d > wrap / 2 else d


def integ_reloads(xs: list[Integ], tol: float = INTEGRATOR_TOL_S) -> list[tuple[float, float]]:
    """(when, jump s) wherever a member's integrator start moved: a reload."""
    return [
        (b.t, circ(b.start, a.start))
        for a, b in zip(xs, xs[1:])
        if abs(circ(b.start, a.start)) > tol
    ]


def integ_spread(latest: dict[str, Integ]) -> float:
    """The spread (s) of the members' integrator starts: 0 when every member integrates the
    same phase."""
    if len(latest) < 2:
        return math.nan
    ref = next(iter(latest.values())).start
    ds = [circ(x.start, ref) for x in latest.values()]
    return max(ds) - min(ds)


def decode_state(data: bytes) -> list[float]:
    import struct

    n = len(data) // 4
    return list(struct.unpack(f"<{n}f", data[: n * 4]))


# --------------------------------------------------------------------------------------
# Fights
# --------------------------------------------------------------------------------------


def converged(plays: dict[str, str]) -> str | None:
    """The one effect every member plays, else None."""
    vals = set(plays.values())
    return vals.pop() if len(vals) == 1 and "" not in vals else None


@dataclass
class Round:
    """One two-client race: who sent first, what each sent, who won."""

    first: str  # client label that sent first
    sent: dict[str, str]  # client label -> effect id
    winner: str | None  # effect every member converged on (None: split)
    loads: int  # loads on the members during the round's hold (after convergence)


def fight_rule(rounds: list[Round]) -> tuple[str | None, str]:
    """Which rule the rounds follow: "last_sender" (the later message wins everywhere),
    "first_sender", a fixed client ("client:<label>"), or None when they disagree or a round
    split the mesh. Deterministic = one rule explains every round."""
    if not rounds or any(r.winner is None for r in rounds):
        return None, "a round left the members on different effects"
    rules: list[set[str]] = []
    for r in rounds:
        winner_client = next((c for c, e in r.sent.items() if e == r.winner), None)
        if winner_client is None:
            return None, f"winner {r.winner!r} was not sent this round"
        other = next(c for c in r.sent if c != r.first)
        s = {f"client:{winner_client}"}
        s.add("first_sender" if winner_client == r.first else "last_sender")
        _ = other
        rules.append(s)
    common = set.intersection(*rules)
    if not common:
        return None, "no single rule explains every round"
    for pref in ("last_sender", "first_sender"):
        if pref in common:
            return pref, f"{pref} in {len(rounds)}/{len(rounds)} rounds"
    return sorted(common)[0], f"{sorted(common)[0]} in {len(rounds)}/{len(rounds)} rounds"


# --------------------------------------------------------------------------------------
# Step policy
# --------------------------------------------------------------------------------------


def step_violations(
    node_steps: list[tuple[float, int]], disturbed_at: float | None, reconverged_at: float | None
) -> tuple[list[tuple[float, int]], list[tuple[float, int]]]:
    """(rejoin steps, violations). An undisturbed member (disturbed_at None) may not step at
    all. A disturbed one may take STEP_ALLOWED_REJOIN steps between the disturbance and its
    re-convergence; any other step is a violation."""
    rejoin, bad = [], []
    for t, d in node_steps:
        if (
            disturbed_at is not None
            and t >= disturbed_at
            and (reconverged_at is None or t <= reconverged_at)
            and len(rejoin) < STEP_ALLOWED_REJOIN
        ):
            rejoin.append((t, d))
        else:
            bad.append((t, d))
    return rejoin, bad


# ------------------------------------------------------------------------------------------
# Health under a weak member (weak-soak): who drops out, for how long, and the links
# ------------------------------------------------------------------------------------------

_MT_ST = re.compile(r"\[mt\] st (\w+) ")
_NB = re.compile(r"\[mesh\] nb id=([0-9a-f]{4}) ([^\r\n]*)")
_NB_KEYS = {"rssi_avg": None, "tx_ok": None, "tx_fail": None, "retries": None, "pwr": None}


def nb_rssi(text: str) -> dict[str, dict]:
    """`MESH NB` lines: per neighbour id, its RSSI and TX counters (no MACs: they stay in
    the saved console logs). Read as key=value, so a field the firmware leaves out or
    reports as -1 (pwr_est with the adaptive loop off) never drops the neighbour."""
    out = {}
    for m in _NB.finditer(text):
        kv = dict(x.split("=", 1) for x in m[2].split() if "=" in x)
        try:
            row = {k: int(kv[k]) for k in _NB_KEYS}
        except (KeyError, ValueError):
            continue  # not a neighbour row this harness knows
        row["pwr_changes"] = int(kv.get("pwr_changes", "0"))
        out[m[1]] = row
    return out


def sync_losses(evs: list[Ev]) -> int:
    """How often this unit's `[mt] st` left `synced` (one per departure, however long)."""
    n, prev = 0, None
    for e in evs:
        m = _MT_ST.search(e.text)
        if not m:
            continue
        if prev == "synced" and m[1] != "synced":
            n += 1
        prev = m[1]
    return n


class Health:
    """Dropout counters over a soak. The gateway's member list is sampled on every drive
    (the app's view: a member it stops listing has dropped out, until it lists it again);
    each member's own get_mesh is sampled less often (its phase and sync; unreachable is
    its AP link, the one a phone would connect over)."""

    def __init__(self, labels: list[str]) -> None:
        self.labels = labels
        self.last_listed: dict[str, bool | None] = {k: None for k in labels}
        self.unlisted_since: dict[str, float] = {}
        self.m = {
            k: {
                "gw_drops": 0,
                "gw_rejoins": 0,
                "gw_unlisted_s": 0.0,
                "polls": 0,
                "unsynced": 0,
                "not_joined": 0,
                "unreachable": 0,
                "errors": {},
            }
            for k in labels
        }
        self.gw_polls = 0
        self.gw_errors: dict[str, int] = {}
        self.t_last: float | None = None

    def gw_sample(self, t: float, listed: dict[str, bool]) -> None:
        self.gw_polls += 1
        self.t_last = t
        for k in self.labels:
            now = listed.get(k, False)
            prev = self.last_listed[k]
            if prev is True and not now:
                self.m[k]["gw_drops"] += 1
                self.unlisted_since[k] = t
            elif prev is False and now:
                self.m[k]["gw_rejoins"] += 1
                if k in self.unlisted_since:
                    self.m[k]["gw_unlisted_s"] += t - self.unlisted_since.pop(k)
            elif prev is None and not now:
                self.unlisted_since[k] = t  # unlisted from the start: counts as time, not a drop
            self.last_listed[k] = now

    def gw_error(self, t: float, what: str) -> None:
        self.gw_errors[what] = self.gw_errors.get(what, 0) + 1

    def member_sample(self, t: float, label: str, phase, sync, err: str | None = None) -> None:
        x = self.m[label]
        x["polls"] += 1
        if err is not None:
            x["unreachable"] += 1
            x["errors"][err] = x["errors"].get(err, 0) + 1
            return
        if phase != 3:
            x["not_joined"] += 1
        if sync != 2:
            x["unsynced"] += 1

    def summary(self) -> dict:
        for k, since in list(self.unlisted_since.items()):
            if self.t_last is not None:
                self.m[k]["gw_unlisted_s"] += self.t_last - since
                self.unlisted_since[k] = self.t_last
        out = {k: dict(v, gw_unlisted_s=round(v["gw_unlisted_s"], 1)) for k, v in self.m.items()}
        return {"gw_polls": self.gw_polls, "gw_errors": self.gw_errors, "members": out}


_RXV = re.compile(
    r"\[mesh\] range rxv settled=(\d+) changed=(\d+) phase_changed=(\d+) unsettled=(\d+)"
)


def rxv_settle(text: str) -> dict:
    """The RX-vector settle counters from MESH RANGE (last line wins; {} if absent)."""
    m = None
    for m in _RXV.finditer(text):
        pass
    if not m:
        return {}
    return dict(zip(("settled", "changed", "phase_changed", "unsettled"), map(int, m.groups())))
