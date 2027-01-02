"""Which phone unit a phone-HITL lane reserves, on whichever rig has one free.

The iOS and Android journeys used to be pinned to one daemon each (mac-mini:8087
and amd-rig:8088) and one unit name each (`ios-phone`, `android-phone`). Phone
benches now differ per rig: hitl-rig-mac-2 names its phones ios-16e, ios-15,
android-qr and android-2m. So a lane reserves by unit TYPE across the same pool the
C6 tests use (tailnet tag discovery), plus the daemons discovery can't reach (it
only probes :8087; amd-rig's phone daemon is on :8088).

A rig can carry a matching unit and still not be able to run a lane: a Mac bench
with no Wi-Fi network in its reservation env can't provision a real C6, and the
Android harness needs the DUT's console tools (a Linux rig container's hitl-flash +
/dev/ttyACM0, or a Mac session's esptool + the board's HITL_ADAPTER_SERIAL). That's per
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
# keyed by rig host name. A Mac bench gives the network in the session env instead
# (the daemon user's ~/.ssh/environment, written by hitl-darwin.nix's benchAp):
# HITL_WIFI_SSID/PASS for every lane, or HITL_ANDROID_WIFI_SSID/PASS for the Android
# lane only (hitl-rig-mac-2's Motorolas are on its bench AP, its iPhones are not).
RIG_WIFI = {"amd-rig": ("amd-rig-ap", "amd-rig-provision")}

# A Linux rig's own network, when the rig names one: HITL_WIFI_SSID/PASS lines in a file its
# phone sessions see. It wins over RIG_WIFI, and the session's env wins over it.
WIFI_FILE = "/run/hitl/dut/wifi.env"
LOAD_WIFI = f'if [ -z "$HITL_WIFI_SSID" ] && [ -r {WIFI_FILE} ]; then . {WIFI_FILE}; fi; '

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
    LOAD_WIFI + 'printf "os=%s\\n" "$(uname -s)"; '
    'printf "wifi_ssid=%s\\n" "$HITL_WIFI_SSID"; '
    'printf "wifi_pass=%s\\n" "${HITL_WIFI_PASS:+set}"; '
    'printf "ios_udid=%s\\n" "${HITL_IOS_UDID:+set}"; '
    # Is that iPhone actually on USB? (yes/no; empty when the rig has no idevice_id.)
    'if [ -n "$HITL_IOS_UDID" ] && command -v idevice_id >/dev/null 2>&1; then '
    'printf "ios_attached=%s\\n" '
    '"$(idevice_id -l 2>/dev/null | grep -qx "$HITL_IOS_UDID" && echo yes || echo no)"; fi; '
    'printf "android_serial=%s\\n" "${HITL_ANDROID_SERIAL:+set}"; '
    # The Android lane's own network (HITL_ANDROID_WIFI_*), when the bench names one
    # for its Android phones only (see RIG_WIFI).
    'printf "android_wifi_ssid=%s\\n" "$HITL_ANDROID_WIFI_SSID"; '
    'printf "android_wifi_pass=%s\\n" "${HITL_ANDROID_WIFI_PASS:+set}"; '
    # The DUT console tools: a Linux rig container's, or a Mac session's.
    'printf "hitl_flash=%s\\n" "$(command -v hitl-flash >/dev/null 2>&1 && echo yes)"; '
    'printf "ttyacm0=%s\\n" "$(test -e /dev/ttyACM0 && echo yes)"; '
    'printf "esptool=%s\\n" "$(command -v esptool.py >/dev/null 2>&1 && echo yes)"; '
    'printf "adapter_serial=%s\\n" "${HITL_ADAPTER_SERIAL:+set}"'
)


def parse_probe(out: str) -> dict[str, str]:
    facts: dict[str, str] = {}
    for line in out.splitlines():
        k, sep, v = line.partition("=")
        if sep:
            facts[k.strip()] = v.strip()
    return facts


def wifi_for(
    rig: str, facts: dict[str, str], ssid: str = "", lane: Lane | None = None
) -> tuple[str, str]:
    """The network the lane provisions the C6 onto, and the session env var holding
    its PSK ("" when it isn't in the session): an explicit ssid, else the session's
    lane-scoped HITL_<LANE>_WIFI_SSID (probed for Android only), else HITL_WIFI_SSID, else the rig's entry
    in RIG_WIFI. ("", "") when the rig has none."""
    if ssid:
        return ssid, ""
    if lane is not None and facts.get(f"{lane.name}_wifi_ssid"):
        var = f"{lane.env_prefix}_WIFI_PASS"
        return facts[f"{lane.name}_wifi_ssid"], var if facts.get(f"{lane.name}_wifi_pass") else ""
    if facts.get("wifi_ssid"):
        return facts["wifi_ssid"], "HITL_WIFI_PASS" if facts.get("wifi_pass") else ""
    if rig in RIG_WIFI:
        return RIG_WIFI[rig][0], ""
    return "", ""


def resolve_wifi(
    rig: str,
    facts: dict[str, str],
    ssid: str,
    psk: str,
    session_psk: Callable[[str], str],
    lane: Lane | None = None,
) -> tuple[str, str]:
    """(ssid, psk) the lane provisions onto (see wifi_for); `session_psk(var)` reads
    the PSK env var `var` from the reserved session, only when that's where the
    network came from."""
    name, var = wifi_for(rig, facts, ssid, lane)
    if ssid:
        return ssid, psk
    if var:
        return name, session_psk(var)
    if name and name == RIG_WIFI.get(rig, ("", ""))[0]:
        return name, RIG_WIFI[rig][1]
    return name, ""


def read_session_psk(res) -> Callable[[str], str]:
    """`session_psk` for resolve_wifi over a reservation's ssh (never logs it)."""

    def read(var: str) -> str:
        if not var.replace("_", "").isalnum():
            raise ValueError(f"not an env var name: {var!r}")
        return res.ssh(LOAD_WIFI + f'printf %s "${var}"', capture=True, timeout=30).stdout or ""

    return read


def darwin(facts: dict[str, str]) -> bool:
    """The reserved session is a Mac's (darwin runner: no container, host tools)."""
    return facts.get("os") == "Darwin"


def unfit_reason(
    lane: Lane, rig: str, facts: dict[str, str], needs_wifi: bool, ssid: str = ""
) -> str:
    """Why the reserved unit can't run this lane, or "" if it can (pure)."""
    if lane is IOS:
        if facts.get("ios_udid") != "set":
            return f"{rig}: the unit's session has no HITL_IOS_UDID (no iPhone to drive)"
        if facts.get("ios_attached") == "no":
            return f"{rig}: the unit's iPhone is not attached (not on USB: unplugged or off)"
    if lane is ANDROID:
        if facts.get("android_serial") != "set":
            return f"{rig}: the unit's session has no HITL_ANDROID_SERIAL (no phone to drive)"
        if darwin(facts):
            # A Mac session: the harness drives the C6 with esptool + pyserial on the
            # port HITL_ADAPTER_SERIAL names (mac_dut.py).
            if facts.get("esptool") != "yes" or facts.get("adapter_serial") != "set":
                return (
                    f"{rig}: the Mac session can't reach the unit's C6 (needs esptool.py on "
                    "PATH and the board's HITL_ADAPTER_SERIAL)"
                )
        elif facts.get("hitl_flash") != "yes" or facts.get("ttyacm0") != "yes":
            return (
                f"{rig}: the Android harness needs a Linux rig container (hitl-flash, "
                f"/dev/ttyACM0) or a Mac session; this unit gives a "
                f"{facts.get('os') or 'non-container'} session without them"
            )
    if needs_wifi and not wifi_for(rig, facts, ssid, lane)[0]:
        return (
            f"{rig}: no Wi-Fi network for the phone and its C6: the session has no "
            + ("HITL_ANDROID_WIFI_SSID or " if lane is ANDROID else "")
            + "HITL_WIFI_SSID/HITL_WIFI_PASS (host config: the daemon user's "
            "~/.ssh/environment)"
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
        # The rig's own health checks suspended it (phone off adb/USB): never pin it.
        if ((u.get("health") or {}).get("state") or "ok") == "suspended":
            continue
        if set(lane.caps).issubset(set(u.get("capabilities") or [])):
            return name
    return ""


def keep_out_of_open_meshes(res, log: Callable[[str], None]) -> None:
    """The lamp of a phone test is erased first, and a lamp in no mesh joins any open mesh in
    range. Keep it out: such a mesh isn't the test's. Units with a second board (`+`) are
    left alone: that board isn't ours to command. `require_kept_out` checks it, once the
    test's firmware runs."""
    if "+" in (res._unit or "") or not getattr(res, "_serial_on", False):
        return
    import serial_capture

    res.keeps_out = True
    try:
        res.ssh(serial_capture.keep_out_cmd(res._serial_dir()), capture=True, timeout=30)
    except Exception as e:  # noqa: BLE001
        log(f"[pool] the lamp may join an open mesh in range: {e}")


def require_kept_out(res, log: Callable[[str], None]) -> None:
    """Call after flashing an erased lamp: it has confirmed that it joins no open mesh, else
    the test ends here."""
    if not getattr(res, "keeps_out", False):
        return
    import serial_capture

    p = res.ssh(serial_capture.kept_out_cmd(res._serial_dir()), capture=True, timeout=70)
    answer = (p.stdout or "").strip()
    if answer == serial_capture.KEPT_OUT:
        log("[pool] the lamp joins no open mesh")
    else:
        raise SystemExit(
            "setup: the lamp joined a mesh that isn't the test's (an open mesh is in range)"
            if answer == "in a mesh"
            else "setup: the lamp didn't confirm that it joins no open mesh "
            f"({answer or (p.stderr or '').strip()[-200:] or 'nothing read'})"
        )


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
            keep_out_of_open_meshes(res, log)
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
