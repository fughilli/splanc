"""The control-link soak's plan: a seeded, reproducible random walk (pure).

A pass is a list of scenarios. Each scenario fixes a topology (which lamp is the
gateway the phone controls, which lamps are its mesh members), a phone and its
transport, and a timeline of events over `duration_s` seconds (>= 300: the owner's
"at least five minutes, hammered the whole time"). Between events the phone hammers
the gateway without pause (the workload: slider drags); the events are the user
journeys, the phone-state changes and the topology changes the walk draws.

Everything here is a pure function of (seed, inventory, options): the same seed and
inventory always give the same plan, so any failure replays exactly (the run records
`--seed` and the scenario index; `--only i` re-runs one scenario). The hardware's own
non-determinism is what the soak measures; the walk itself never varies.

The walk is bounded: scenario topologies cover every mesh size 1..N with each lamp as
the gateway in turn before repeating (and every lamp kind the inventory has, P4+C6,
C6-only, P4-only), and every event kind is drawn with a weight and gated on the state
it needs (a member to remove, a removed lamp to add back, no second power cut while
one lamp is still dark), so a pass explores the whole state space without wandering
into impossible states.
"""

from __future__ import annotations

import json
import random
from dataclasses import asdict, dataclass, field

MIN_DURATION_S = 300.0

# Lamp kinds (an inventory entry's `kind`).
C6, P4C6, P4 = "c6", "p4c6", "p4"
KINDS = (C6, P4C6, P4)

# Event kinds, by family. Journeys are things a user does with the app; phone events
# change the phone's state; topology events change the lamps.
JOURNEYS = (
    "slider_flick",  # fast flicks across one uniform slider (many moves/s)
    "slider_sweep",  # one slow continuous drag end to end (~10 s held)
    "multi_slider",  # alternate drags over every uniform slider
    "brightness",  # drag the output-level (brightness) slider
    "power_toggle",  # lamp off, then on again
    "effect_change",  # start another effect (crossfades on a mesh)
    "mesh_control_toggle",  # "Control the whole mesh" off and on (mesh only)
    "device_sheet",  # open the device details sheet, read the mesh section, close
    "reload",  # the page reloads (a pull-to-refresh)
    "ota_gateway",  # Devices > details > Firmware > "Update <lamp> over Wi-Fi" (opt-in: --ota)
    "share_effect",  # write a ~10 KB effect in the editor and push it (chunked mesh share; --share)
)
PHONE_EVENTS = (
    "background",  # home button, N s away, back to Chrome
    "screen_off",  # power button, N s dark, wake + unlock
    "chrome_restart",  # Chrome force-stopped and relaunched on the app
    "wifi_toggle",  # Wi-Fi off N s, back on (a network change)
)
TOPOLOGY_EVENTS = (
    "member_reset",  # a member reboots (watchdog-like reset)
    "member_power_cut",  # a member goes dark abruptly for N s, then cold-boots
    "gateway_reset",  # the gateway the phone holds reboots
    "gateway_power_cut",  # the gateway goes dark N s
    "member_remove",  # Remove from mesh, in the app
    "member_add",  # Add a fixture to this mesh, in the app (a removed one)
    "ota_member",  # a member updates over the air while the phone drives the gateway (--ota)
)
EVENT_KINDS = JOURNEYS + PHONE_EVENTS + TOPOLOGY_EVENTS

# Relative draw weights. Journeys dominate (the owner's reports: slider moves, firmware
# updates, "other times"); topology and phone events are rarer but each is a whole
# class of drop.
WEIGHTS = {
    "slider_flick": 6,
    "slider_sweep": 4,
    "multi_slider": 4,
    "brightness": 4,
    "power_toggle": 2,
    "effect_change": 3,
    "mesh_control_toggle": 1,
    "device_sheet": 2,
    "reload": 1,
    "background": 2,
    "screen_off": 2,
    "chrome_restart": 1,
    "wifi_toggle": 1,
    "member_reset": 2,
    "member_power_cut": 2,
    "gateway_reset": 1,
    "gateway_power_cut": 1,
    "member_remove": 1,
    "member_add": 2,
    "ota_gateway": 4,
    "share_effect": 3,
    "ota_member": 3,
}

# Kinds a pass draws only when asked (they need extra artifacts, here a test-key OTA
# loader on the lamps and a signed package staged with the app). Kept out of the
# default set so an existing seed's walk is unchanged.
OPT_IN = {"ota_gateway", "ota_member", "share_effect"}
# How long an over-the-air update keeps the gateway busy (handoff into the loader,
# 1.6 MB transfer, boot into the new image, health check): nothing else is drawn
# against the gateway meanwhile.
OTA_BUSY_S = 150.0

# Events the phone or the harness causes that take the control link down on purpose.
# The link is then allowed to drop, but must come back without user action, and the
# time it takes is measured. Every other drop is a failure.
LINK_TAKING = {"background", "screen_off", "chrome_restart", "wifi_toggle", "reload", "ota_gateway"}
GATEWAY_TAKING = {"gateway_reset", "gateway_power_cut"}

# Events that need a mesh (at least one member, or a removed lamp to add back).
NEEDS_MEMBER = {
    "member_reset",
    "member_power_cut",
    "member_remove",
    "mesh_control_toggle",
    "ota_member",
}


@dataclass(frozen=True)
class Lamp:
    label: str  # short id in the plan and the logs (a, b, ...)
    unit: str  # the rig unit it is (c6-red, p4-0, ...)
    kind: str = C6


@dataclass
class Event:
    t: float  # seconds after the scenario's hammer starts
    kind: str
    target: str = ""  # a lamp label for topology events
    hold_s: float = 0.0  # how long the phone stays away / the lamp stays dark


@dataclass
class Scenario:
    index: int
    seed: int  # this scenario's own seed (derived from the pass seed)
    duration_s: float
    phone: str
    transport: str  # "wss" | "ble"
    gateway: str  # lamp label
    members: list[str]  # lamp labels, gateway excluded
    events: list[Event] = field(default_factory=list)

    @property
    def size(self) -> int:
        return 1 + len(self.members)

    def kinds(self, lamps: dict[str, Lamp]) -> str:
        """The topology's lamp-kind mix: c6, p4c6, p4, or mixed."""
        ks = sorted({lamps[x].kind for x in [self.gateway, *self.members]})
        return ks[0] if len(ks) == 1 else "mixed(" + "+".join(ks) + ")"


def topologies(lamps: list[Lamp], rng: random.Random, n: int) -> list[tuple[str, list[str]]]:
    """`n` (gateway, members) pairs that sweep the space before repeating: sizes cycle
    1..N, the gateway rotates over every lamp (and so every kind), and the members are
    a random subset of the rest of that size."""
    labels = [x.label for x in lamps]
    if not labels:
        return []
    sizes = list(range(1, len(labels) + 1))
    gws = labels[:]
    rng.shuffle(gws)
    out: list[tuple[str, list[str]]] = []
    i = 0
    while len(out) < n:
        size = sizes[i % len(sizes)]
        gw = gws[(i // len(sizes) + i) % len(gws)]
        rest = [x for x in labels if x != gw]
        members = sorted(rng.sample(rest, size - 1))
        out.append((gw, members))
        i += 1
    return out


def walk(
    rng: random.Random,
    duration_s: float,
    gateway: str,
    members: list[str],
    allowed: set[str],
    mean_gap_s: float = 25.0,
) -> list[Event]:
    """The scenario's timeline: events at exponential gaps (mean `mean_gap_s`), each
    drawn by weight among the kinds its state allows."""
    events: list[Event] = []
    in_mesh = list(members)
    removed: list[str] = []
    dark_until: dict[str, float] = {}
    t = rng.uniform(8.0, 15.0)  # the hammer runs alone first: a clean baseline
    while t < duration_s - 20.0:
        live_members = [m for m in in_mesh if dark_until.get(m, 0.0) <= t]
        gw_dark = dark_until.get(gateway, 0.0) > t
        ok = []
        for k in EVENT_KINDS:
            if k not in allowed:
                continue
            if k in NEEDS_MEMBER and not live_members:
                continue
            if k == "member_add" and not removed:
                continue
            if k in GATEWAY_TAKING and (gw_dark or any(v > t for v in dark_until.values())):
                continue
            if k == "member_power_cut" and any(v > t for v in dark_until.values()):
                continue
            if k in ("ota_gateway", "ota_member") and any(v > t for v in dark_until.values()):
                continue
            ok.append(k)
        if not ok:
            t += mean_gap_s
            continue
        kind = rng.choices(ok, weights=[WEIGHTS[k] for k in ok])[0]
        ev = Event(t=round(t, 1), kind=kind)
        if kind in ("member_reset", "member_power_cut", "member_remove", "ota_member"):
            ev.target = rng.choice(live_members)
        elif kind == "member_add":
            ev.target = rng.choice(removed)
        elif kind in GATEWAY_TAKING:
            ev.target = gateway
        if kind in ("background", "screen_off"):
            ev.hold_s = round(rng.choice([3.0, 10.0, 30.0, 75.0]) * rng.uniform(0.8, 1.2), 1)
        elif kind == "wifi_toggle":
            ev.hold_s = round(rng.uniform(3.0, 20.0), 1)
        elif kind in ("member_power_cut", "gateway_power_cut"):
            ev.hold_s = round(rng.choice([2.0, 8.0, 25.0, 60.0]) * rng.uniform(0.8, 1.2), 1)
        if kind == "member_remove":
            in_mesh.remove(ev.target)
            removed.append(ev.target)
        elif kind == "member_add":
            removed.remove(ev.target)
            in_mesh.append(ev.target)
        if kind in ("member_power_cut", "gateway_power_cut"):
            dark_until[ev.target] = t + ev.hold_s + 25.0  # dark + its cold boot
        elif kind in ("member_reset", "gateway_reset"):
            dark_until[ev.target] = t + 20.0
        elif kind == "ota_gateway":
            dark_until[gateway] = t + OTA_BUSY_S
        elif kind == "ota_member":
            # The phone keeps driving the gateway meanwhile: only the member is busy.
            dark_until[ev.target] = t + OTA_BUSY_S
        events.append(ev)
        # The next event comes after this one's own hold (an update: until it is through),
        # plus the gap.
        t += ev.hold_s + (OTA_BUSY_S if kind == "ota_gateway" else 0.0)
        t += rng.expovariate(1.0 / mean_gap_s)
    return events


def plan(
    seed: int,
    lamps: list[Lamp],
    phones: list[str],
    scenarios: int,
    duration_s: float = MIN_DURATION_S,
    transports: tuple[str, ...] = ("wss",),
    allowed: set[str] | None = None,
    max_size: int = 0,
    full_mesh: bool = False,
) -> list[Scenario]:
    """The pass: `scenarios` scenarios from `seed` (pure). `full_mesh`: every scenario is
    the whole inventory in one mesh, the gateway rotating (a field installation's shape)."""
    if duration_s < MIN_DURATION_S:
        raise ValueError(f"scenario duration {duration_s}s < the {MIN_DURATION_S:.0f}s floor")
    if not lamps or not phones:
        raise ValueError("a plan needs at least one lamp and one phone")
    rng = random.Random(seed)
    pool = lamps if not max_size else lamps[: max(1, max_size)]
    allowed = set(EVENT_KINDS) - OPT_IN if allowed is None else set(allowed)
    out = []
    if full_mesh:
        labels = [x.label for x in pool]
        topo = [
            (labels[i % len(labels)], [x for x in labels if x != labels[i % len(labels)]])
            for i in range(scenarios)
        ]
    else:
        topo = topologies(pool, rng, scenarios)
    for i, (gw, members) in enumerate(topo):
        s_seed = rng.randrange(1 << 31)
        srng = random.Random(s_seed)
        phone = phones[i % len(phones)]
        transport = transports[i % len(transports)]
        out.append(
            Scenario(
                index=i,
                seed=s_seed,
                duration_s=float(duration_s),
                phone=phone,
                transport=transport,
                gateway=gw,
                members=members,
                events=walk(srng, duration_s, gw, members, allowed),
            )
        )
    return out


def to_json(scenarios: list[Scenario]) -> str:
    return json.dumps([asdict(s) for s in scenarios], indent=1)


def from_json(text: str) -> list[Scenario]:
    out = []
    for d in json.loads(text):
        evs = [Event(**e) for e in d.pop("events")]
        out.append(Scenario(**d, events=evs))
    return out


def parse_lamps(spec: str) -> list[Lamp]:
    """`a=c6-red:c6,b=p4-0:p4c6,...` (kind defaults to c6)."""
    out = []
    for part in [p for p in spec.split(",") if p.strip()]:
        label, rest = part.split("=", 1)
        unit, _, kind = rest.partition(":")
        kind = kind or C6
        if kind not in KINDS:
            raise ValueError(f"lamp {label}: unknown kind {kind!r} (one of {KINDS})")
        out.append(Lamp(label.strip(), unit.strip(), kind))
    return out
