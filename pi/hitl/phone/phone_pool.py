"""Which phone unit a phone-HITL lane reserves, on whichever rig has one free.

The iOS and Android journeys used to be pinned to one daemon each (mac-mini:8087
and amd-rig:8088) and one unit name each (`ios-phone`, `android-phone`). Phone
benches now differ per rig: hitl-rig-mac-2 names its phones ios-16e, ios-15,
android-qr and android-2m. So a lane reserves by unit TYPE across the same pool the
C6 tests use (tailnet tag discovery), plus the daemons discovery can't reach (it
only probes :8087; amd-rig's phone daemon is on :8088).

A rig can carry a matching unit and still not be able to run a lane: a Mac bench
with no Wi-Fi network in its reservation env can't provision a real C6, and the
Android harness needs a Linux rig container (hitl-flash, /dev/ttyACM0). That's per
rig config, invisible in /status, so the lane checks the reserved session (see
`unfit_reason`) and, unless the caller pinned the rig or unit, releases it and
tries the next rig. When no rig is left the run FAILS with every rig's reason; it
never SKIPs.

Pins, for debugging: `--server` / $HITL_<LANE>_SERVER / $HITL_SERVER pins a daemon,
`--unit` / $HITL_<LANE>_UNIT / $HITL_DEVICE pins a unit by name. A pinned run is
never routed away: an unfit pinned unit fails with its reason.

The selection and fitness rules are pure (env dicts in, kwargs/reasons out) and
unit-tested in phone_pool_test.py; `acquire` takes the Reservation class and the
probe as arguments so its loop tests without a network.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Callable

# Daemons tailnet discovery can't reach: it probes each tagged rig's :8087 only, and
# amd-rig runs its phone daemon (the android-phone unit) on :8088. Override with
# $HITL_EXTRA_SERVERS (comma/space list; "none" for none).
DEFAULT_EXTRA_SERVERS = ("http://amd-rig:8088",)

# Lab provisioning networks a rig serves its phone units without putting them in the
# reservation env. World-readable bench creds (amd-rig's hostapd, hitl-amd-ap.nix),
# keyed by rig host name. A Mac bench gives HITL_WIFI_SSID/PASS in the session env
# instead (the daemon user's ~/.ssh/environment).
RIG_WIFI = {"amd-rig": ("amd-rig-ap", "amd-rig-provision")}

# Most rigs one acquire() routes away from before it gives up.
MAX_ROUTE_AWAY = 8


@dataclass(frozen=True)
class Lane:
    name: str  # log label
    env_prefix: str  # HITL_IOS / HITL_ANDROID: the lane's pin env vars
    unit_type: str  # the daemon unit type the lane runs on
    caps: tuple[str, ...]  # capabilities it needs from that unit
    owner: str  # default reservation owner


IOS = Lane("ios", "HITL_IOS", "ios-phone", ("ios-device", "real-ble"), "ios-ci")
ANDROID = Lane("android", "HITL_ANDROID", "android-phone", ("adb", "real-ble"), "android-ci")
# The iOS Simulator + a real C6 over the ImpossiBLE bridge (mac-mini's `ios-sim`). Its
# units are pin_only (see catalog-mac.json), so a run names the unit; see
# ios_reservation.py --phone-target ios-sim.
IOS_SIM = Lane("ios-sim", "HITL_IOS_SIM", "ios-sim", ("ios-sim", "real-ble"), "ios-ci")


def _hosts(raw: str) -> list[str]:
    return raw.replace(",", " ").split()


def extra_servers(env: dict[str, str]) -> list[str]:
    """$HITL_EXTRA_SERVERS, else DEFAULT_EXTRA_SERVERS; "none" = no extra daemon.
    (Empty means unset: CI exports an unset repo variable as "".)"""
    hosts = _hosts(env.get("HITL_EXTRA_SERVERS") or "")
    if not hosts:
        return list(DEFAULT_EXTRA_SERVERS)
    return [] if hosts == ["none"] else hosts


def pins(lane: Lane, env: dict[str, str], server: str = "", unit: str = "") -> tuple[str, str]:
    """(server, unit) pins: an explicit argument, else the lane's env, else the
    generic $HITL_SERVER / $HITL_DEVICE. Empty = not pinned."""
    server = server or env.get(lane.env_prefix + "_SERVER") or env.get("HITL_SERVER") or ""
    unit = unit or env.get(lane.env_prefix + "_UNIT") or env.get("HITL_DEVICE") or ""
    return server, unit


def reservation_kwargs(
    lane: Lane, env: dict[str, str], server: str = "", unit: str = "", owner: str = ""
) -> dict:
    """hitl_client.Reservation keyword args for this lane.

    Unpinned: any unit of the lane's type with its caps, on any rig in the pool
    (discovery + the extra daemons). A pinned unit is matched by name alone: a
    pinned unit may be a pin_only variant of another type (ios-16e+coil is type
    ios-phone-coil). Phone benches serve no rig AP (the phone and its C6 share the
    bench's own network), so the pool's AP-only routing is off."""
    server, unit = pins(lane, env, server, unit)
    kw: dict = {
        "server": server or None,
        "owner": owner or env.get("HITL_OWNER") or lane.owner,
        "extra_servers": extra_servers(env),
        "needs_ap": False,
    }
    if unit:
        kw["device"] = unit
    else:
        kw["sku"] = lane.unit_type
        kw["require_caps"] = list(lane.caps)
    return kw


# Run in the reserved session: what the lane needs to know about it, without
# printing a secret (the PSK is reported only as present or not).
PROBE_CMD = (
    'printf "os=%s\\n" "$(uname -s)"; '
    'printf "wifi_ssid=%s\\n" "$HITL_WIFI_SSID"; '
    'printf "wifi_pass=%s\\n" "${HITL_WIFI_PASS:+set}"; '
    'printf "ios_udid=%s\\n" "${HITL_IOS_UDID:+set}"; '
    # Is that iPhone actually on USB? (yes/no; empty when the rig has no idevice_id.)
    'if [ -n "$HITL_IOS_UDID" ] && command -v idevice_id >/dev/null 2>&1; then '
    'printf "ios_attached=%s\\n" '
    '"$(idevice_id -l 2>/dev/null | grep -qx "$HITL_IOS_UDID" && echo yes || echo no)"; fi; '
    'printf "ios_sim=%s\\n" "${HITL_IOS_SIM_UDID:+set}"; '
    'printf "ios_sim_ble=%s\\n" "$HITL_IOS_SIM_BLE"; '
    # The ImpossiBLE provider's socket: the bridge is up (ios-sim real BLE).
    'printf "impossible_sock=%s\\n" "$(test -S /tmp/impossible.sock && echo yes)"; '
    'printf "android_serial=%s\\n" "${HITL_ANDROID_SERIAL:+set}"; '
    'printf "hitl_flash=%s\\n" "$(command -v hitl-flash >/dev/null 2>&1 && echo yes)"; '
    'printf "ttyacm0=%s\\n" "$(test -e /dev/ttyACM0 && echo yes)"'
)


def parse_probe(out: str) -> dict[str, str]:
    facts: dict[str, str] = {}
    for line in out.splitlines():
        k, sep, v = line.partition("=")
        if sep:
            facts[k.strip()] = v.strip()
    return facts


def wifi_for(rig: str, facts: dict[str, str], ssid: str = "", psk: str = "") -> tuple[str, bool]:
    """The network the lane provisions the C6 onto, and whether its PSK comes from
    the session env: an explicit ssid, else the session's HITL_WIFI_SSID, else the
    rig's entry in RIG_WIFI. ("", False) when the rig has none."""
    if ssid:
        return ssid, False
    if facts.get("wifi_ssid"):
        return facts["wifi_ssid"], bool(facts.get("wifi_pass"))
    if rig in RIG_WIFI:
        return RIG_WIFI[rig][0], False
    return "", False


def resolve_wifi(
    rig: str, facts: dict[str, str], ssid: str, psk: str, session_psk: Callable[[], str]
) -> tuple[str, str]:
    """(ssid, psk) the lane provisions onto (see wifi_for); `session_psk` reads
    HITL_WIFI_PASS from the reserved session, only when that's where the network
    came from."""
    name, from_session = wifi_for(rig, facts, ssid)
    if ssid:
        return ssid, psk
    if from_session:
        return name, session_psk()
    if name:
        return name, RIG_WIFI[rig][1]
    return "", ""


def unfit_reason(
    lane: Lane, rig: str, facts: dict[str, str], needs_wifi: bool, ssid: str = ""
) -> str:
    """Why the reserved unit can't run this lane, or "" if it can (pure)."""
    if lane is IOS:
        if facts.get("ios_udid") != "set":
            return f"{rig}: the unit's session has no HITL_IOS_UDID (no iPhone to drive)"
        if facts.get("ios_attached") == "no":
            return f"{rig}: the unit's iPhone is not attached (not on USB: unplugged or off)"
    if lane is IOS_SIM:
        if facts.get("ios_sim") != "set":
            return f"{rig}: the unit's session has no HITL_IOS_SIM_UDID (no simulator to drive)"
        if facts.get("ios_sim_ble") == "impossible" and facts.get("impossible_sock") != "yes":
            return (
                f"{rig}: the unit's BLE bridge is down: the ImpossiBLE-Mac provider is not "
                "running (no /tmp/impossible.sock; it runs in the build user's login session)"
            )
    if lane is ANDROID:
        if facts.get("android_serial") != "set":
            return f"{rig}: the unit's session has no HITL_ANDROID_SERIAL (no phone to drive)"
        if facts.get("hitl_flash") != "yes" or facts.get("ttyacm0") != "yes":
            return (
                f"{rig}: the Android harness runs only in a Linux rig container (hitl-flash, "
                f"/dev/ttyACM0); this unit gives a {facts.get('os') or 'non-container'} session"
            )
    if needs_wifi and not wifi_for(rig, facts, ssid)[0]:
        return (
            f"{rig}: no Wi-Fi network for the phone and its C6: the session has no "
            "HITL_WIFI_SSID/HITL_WIFI_PASS (host config: the daemon user's ~/.ssh/environment)"
        )
    return ""


def unit_scoped(lane: Lane, facts: dict[str, str]) -> bool:
    """Whether an unfit verdict is about the reserved unit's own phone (its UDID /
    serial missing, its iPhone off USB) rather than the rig (no network for the
    lane, not a Linux container). A rig serves several phone units (mac-mini:
    ios-phone + ios-phone-2; hitl-rig-mac-2: ios-16e + ios-15), so a unit-scoped
    problem routes to a sibling unit on the same rig, not off the rig."""
    if lane is IOS:
        return facts.get("ios_udid") != "set" or facts.get("ios_attached") == "no"
    if lane is IOS_SIM:
        return facts.get("ios_sim") != "set"
    if lane is ANDROID:
        return facts.get("android_serial") != "set"
    return False


def sibling_unit(lane: Lane, status: dict, skip: set[str]) -> str:
    """A unit on this rig, other than `skip`, that the lane could run on: its type
    and caps (free or busy: pinning it queues on the same rig). "" if none."""
    for u in status.get("units") or []:
        name = u.get("name") or ""
        if not name or name in skip or u.get("type") != lane.unit_type:
            continue
        if set(lane.caps).issubset(set(u.get("capabilities") or [])):
            return name
    return ""


def acquire(
    lane: Lane,
    kwargs: dict,
    needs_wifi: bool,
    ssid: str = "",
    reservation_cls=None,
    host_of: Callable[[str], str] | None = None,
    log: Callable[[str], None] = lambda m: print(m, flush=True),
    status_of: Callable[[str], dict] | None = None,
):
    """Reserve a unit that can run `lane`; returns (reservation, probe facts).

    An unpinned run routes away from a rig whose unit is unfit (released at once)
    and tries the rest of the pool. A pinned run, or a pool with no fit rig left,
    raises SystemExit naming every reason: that's a FAIL, never a skip.

    When the problem is the unit's own phone (see unit_scoped), the next try pins a
    sibling unit on the same rig (from its /status) before leaving the rig."""
    if reservation_cls is None or host_of is None or status_of is None:
        import hitl_client

        reservation_cls = reservation_cls or hitl_client.Reservation
        host_of = host_of or hitl_client._host_of
        status_of = status_of or (lambda base: hitl_client._get(base + "/status", timeout=10))
    pinned = bool(kwargs.get("server") or kwargs.get("device"))
    excluded: list[str] = []
    unfit_units: dict[str, set[str]] = {}  # server -> its units found unfit
    reasons: list[str] = []
    next_kw = kwargs
    for _ in range(MAX_ROUTE_AWAY + 1):
        res = reservation_cls(**next_kw, exclude_servers=list(excluded))
        try:
            res.acquire()
        except Exception as e:  # noqa: BLE001 — no matching unit left (or a rig down)
            if reasons:
                raise SystemExit(
                    f"FAIL: no rig can run the {lane.name} journeys: "
                    + "; ".join(reasons)
                    + f"; then: {e}"
                ) from e
            raise
        try:
            facts = parse_probe(res.ssh(PROBE_CMD, capture=True, timeout=60).stdout or "")
            why = unfit_reason(lane, host_of(res.server or ""), facts, needs_wifi, ssid)
        except BaseException:
            res.release()
            raise
        if not why:
            log(f"[{lane.name}-pool] {res._unit} on {res.server} can run the journeys")
            return res, facts
        reasons.append(f"{res._unit}@{why}")
        res.release()
        if pinned:
            raise SystemExit(f"FAIL: the pinned unit can't run the {lane.name} journeys: {why}")
        next_kw = kwargs
        if unit_scoped(lane, facts) and res.server and res._unit:
            skip = unfit_units.setdefault(res.server, set())
            skip.add(res._unit)
            try:
                other = sibling_unit(lane, status_of(res.server), skip)
            except Exception:  # noqa: BLE001 — rig unreachable now: just leave it
                other = ""
            if other:
                log(f"[{lane.name}-pool] {res._unit} can't run it ({why}); trying {other}")
                next_kw = {**kwargs, "server": res.server, "device": other}
                continue
        log(f"[{lane.name}-pool] routing away from {res.server}: {why}")
        excluded.append(res.server)
    raise SystemExit(f"FAIL: no rig can run the {lane.name} journeys: " + "; ".join(reasons))
