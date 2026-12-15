#!/usr/bin/env python3
"""Put a bench phone on its rig's own AP, idempotently: check first, join if needed.

Runs IN a reserved phone unit's session (it needs the unit's adb / device env),
stdlib only, so the harness ships it like the other phone tools:

    python3 ensure_phone_on_ap.py --check                 # print ssid=<current>
    python3 ensure_phone_on_ap.py --ensure                # join $HITL_WIFI_SSID if not on it
    python3 ensure_phone_on_ap.py --ensure --forget BigVibes   # + drop a home network

The network comes from the rig, never the repo: --ssid / $HITL_WIFI_SSID, with the
PSK from $HITL_WIFI_PASS (the session env a Mac rig sets from its daemon user's
~/.ssh/environment). The PSK is never printed.

Android (adb, $HITL_ANDROID_SERIAL): read the current network from `cmd wifi
status`; join with `cmd wifi connect-network` where the build has it, else a
shell network suggestion (`cmd wifi add-suggestion`), else the Settings-UI join of
android_ble_provision.py (Android 10, which blocks `cmd wifi` joins for the shell
uid). `--forget` removes a saved home network so the phone can't drift back to it.
It also turns the phone's captive-portal check off: a bench AP has no internet, and
Android otherwise drops a shell-joined network as "no internet" minutes later.

iOS has no command-line way to read or change an unsupervised iPhone's Wi-Fi:
joining needs UI automation of Settings (an XCUITest run through the Mac's
signing setup), which the bench's build server doesn't offer yet. --ensure on an
iOS unit says so and exits 3; join it once by hand and switch Auto-Join off for the
home network. The iOS lane still checks the rig names a network (phone_pool).

Exit status: 0 on the AP (or joined), 1 failed to join, 2 usage/env error,
3 not supported for this phone.
"""

from __future__ import annotations

import argparse
import os
import re
import subprocess
import sys
import time

_SSID_RE = re.compile(r'(?:connected to|SSID:)\s*"([^"]*)"')


def parse_status_ssid(status: str) -> str:
    """The SSID `cmd wifi status` reports the phone associated with, or ""."""
    m = _SSID_RE.search(status or "")
    return m.group(1) if m else ""


def parse_networks(listing: str) -> list[tuple[str, str]]:
    """(networkId, ssid) rows of `cmd wifi list-networks`."""
    rows = []
    for line in (listing or "").splitlines()[1:]:
        parts = line.split()
        if len(parts) >= 2 and parts[0].isdigit():
            rows.append((parts[0], " ".join(parts[1:-1]) if len(parts) > 2 else parts[1]))
    return rows


def forget_ids(listing: str, ssids: list[str]) -> list[str]:
    want = set(ssids)
    return sorted({nid for nid, ssid in parse_networks(listing) if ssid in want})


def adb_prefix() -> list[str]:
    adb = os.environ.get("ADB") or "adb"
    serial = os.environ.get("HITL_ANDROID_SERIAL", "")
    return [adb] + (["-s", serial] if serial else [])


def _sh(cmd: list[str], timeout: float = 30) -> str:
    p = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
    return (p.stdout or "") + (p.stderr or "")


def wifi_cmd_denied(out: str) -> bool:
    """Whether `cmd wifi` refused the shell uid (Samsung, Android 10): "Uid 2000 does
    not have access to wifi commands". The phone's state is then UNKNOWN from it."""
    low = (out or "").lower()
    return (
        "securityexception" in low
        or "security exception" in low
        or "does not have access to wifi" in low
    )


_WIFIINFO_RE = re.compile(r'mWifiInfo:?\s*\[?\s*SSID:\s*"?([^",\]\n]*?)"?\s*,[^\n]*')


def parse_dumpsys_wifi_ssid(dump: str) -> str:
    """The associated SSID from `dumpsys wifi`'s `mWifiInfo` line, trusted only with
    `Supplicant state: COMPLETED` on that line; "" if not associated. Needs no root."""
    for m in _WIFIINFO_RE.finditer(dump or ""):
        ssid = m.group(1).strip()
        if ssid.lower() in ("", "<unknown ssid>", "null", "<none>", "0x"):
            continue
        if re.search(r"Supplicant state:\s*COMPLETED", m.group(0)):
            return ssid
    return ""


def parse_connectivity_ssid(dump: str) -> str:
    """The connected WIFI network's SSID from `dumpsys connectivity` (the network
    agent's `extra:` field, or an `SSID: "<ssid>"` in its capabilities)."""
    for line in (dump or "").splitlines():
        if "WIFI" not in line or "CONNECTED" not in line:
            continue
        m = re.search(r'extra:\s*"([^"]+)"', line) or re.search(r'SSID:\s*"([^"]+)"', line)
        if m:
            return m.group(1).strip()
    return ""


def android_ssid() -> str | None:
    """The SSID the phone is on, "" when it is on none, or None when it can't be told
    (`cmd wifi` denied to the shell uid and dumpsys shows no association)."""
    status = _sh(adb_prefix() + ["shell", "cmd", "wifi", "status"])
    denied = wifi_cmd_denied(status)
    if not denied:
        ssid = parse_status_ssid(status)
        if ssid:
            return ssid
    ssid = parse_dumpsys_wifi_ssid(_sh(adb_prefix() + ["shell", "dumpsys", "wifi"]))
    if ssid:
        return ssid
    ssid = parse_connectivity_ssid(_sh(adb_prefix() + ["shell", "dumpsys", "connectivity"]))
    if ssid:
        return ssid
    return None if denied else ""


def _show(ssid: str | None) -> str:
    return "unknown" if ssid is None else ssid


def join_plan(help_text: str, ssid: str, psk: str) -> list[list[str]]:
    """The adb shell commands to try, in order, for this phone's `cmd wifi`."""
    sec = "wpa2" if psk else "open"
    tail = [ssid, sec] + ([psk] if psk else [])
    plans = []
    if "connect-network" in help_text:
        plans.append(["cmd", "wifi", "connect-network", *tail])
    if "add-suggestion" in help_text:
        # Re-adding an existing suggestion is a no-op that keeps its selection
        # status, so drop it first: that clears a NO_INTERNET_PERMANENT disable.
        if "remove-suggestion" in help_text:
            plans.append(["cmd", "wifi", "remove-suggestion", ssid])
        plans.append(["cmd", "wifi", "add-suggestion", *tail])
    return plans


# A bench AP is intra-subnet only (no internet, by design: pf drops everything
# off-subnet). Android's NetworkMonitor then fails validation and marks a
# shell-added network NO_INTERNET_PERMANENT, dropping the phone off the AP minutes
# later. With the captive-portal check off, validation is skipped and the network
# counts as validated. A phone (DUT) setting; harmless on a test phone.
NO_VALIDATION = ["settings", "put", "global", "captive_portal_mode", "0"]


def android_ensure(ssid: str, psk: str, forget: list[str], wait: float) -> int:
    before = android_ssid()
    print(f"before: ssid={_show(before)}", flush=True)
    _sh(adb_prefix() + ["shell", *NO_VALIDATION])
    if forget:
        listing = _sh(adb_prefix() + ["shell", "cmd", "wifi", "list-networks"])
        for nid in forget_ids(listing, [f for f in forget if f != ssid]):
            _sh(adb_prefix() + ["shell", "cmd", "wifi", "forget-network", nid])
            print(f"forgot saved network id {nid}", flush=True)
    if before == ssid:
        print(f"after: ssid={before} (already on it)", flush=True)
        return 0
    helps = _sh(adb_prefix() + ["shell", "cmd", "wifi", "help"])
    if wifi_cmd_denied(helps):
        helps = ""  # no shell joins on this phone: straight to the Settings UI
    for argv in join_plan(helps, ssid, psk):
        print(f"joining with: cmd wifi {argv[2]} {ssid!r}", flush=True)
        _sh(adb_prefix() + ["shell", *argv], timeout=60)
        if argv[2] == "remove-suggestion":
            continue
        deadline = time.time() + wait
        while time.time() < deadline:
            cur = android_ssid()
            if cur == ssid:
                print(f"after: ssid={cur}", flush=True)
                return 0
            time.sleep(2)
    # Last resort: drive the Settings UI (Android 10 blocks shell joins).
    here = os.path.dirname(os.path.abspath(__file__))
    tool = os.path.join(here, "android_ble_provision.py")
    if os.path.exists(tool):
        print("joining through the Settings UI", flush=True)
        out = _sh(
            [sys.executable, tool, "--mode", "join-wifi", "--ssid", ssid, "--password", psk],
            timeout=240,
        )
        for line in out.splitlines():
            if psk and psk in line:
                line = line.replace(psk, "<psk>")
            print(f"  ui: {line}", flush=True)
        cur = android_ssid()
        # The UI tool confirms association itself (dumpsys); a read-back that can't
        # tell (None) doesn't overrule it, only a different network does.
        if "JOIN OK" in out and cur in (ssid, None):
            note = "" if cur else " (confirmed by the Settings-UI join)"
            print(f"after: ssid={ssid}{note}", flush=True)
            return 0
    print(f"after: ssid={_show(android_ssid())} (could not join {ssid!r})", flush=True)
    return 1


def phone_kind(env: dict[str, str]) -> str:
    if env.get("HITL_ANDROID_SERIAL"):
        return "android"
    if env.get("HITL_IOS_UDID"):
        return "ios"
    return ""


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    mode = ap.add_mutually_exclusive_group(required=True)
    mode.add_argument("--check", action="store_true", help="print the current SSID")
    mode.add_argument("--ensure", action="store_true", help="join the AP if not on it")
    ap.add_argument("--ssid", default=os.environ.get("HITL_WIFI_SSID", ""))
    ap.add_argument(
        "--forget", action="append", default=[], help="saved network to remove (repeatable)"
    )
    ap.add_argument("--wait", type=float, default=30.0, help="seconds per join attempt")
    args = ap.parse_args(argv)
    kind = phone_kind(dict(os.environ))
    if not kind:
        print("no phone in this session (HITL_ANDROID_SERIAL / HITL_IOS_UDID)", file=sys.stderr)
        return 2
    if kind == "ios":
        print("ssid=unknown (iOS exposes no Wi-Fi state to the command line)", flush=True)
        if args.ensure:
            print(
                "iOS: joining needs Settings UI automation (XCUITest via the build server), "
                "not available yet; join this iPhone by hand and turn Auto-Join off for the "
                "home network",
                flush=True,
            )
            return 3
        return 0
    if args.check:
        print(f"ssid={_show(android_ssid())}", flush=True)
        return 0
    if not args.ssid:
        print("no AP: pass --ssid or set HITL_WIFI_SSID in the rig's session env", file=sys.stderr)
        return 2
    return android_ensure(args.ssid, os.environ.get("HITL_WIFI_PASS", ""), args.forget, args.wait)


if __name__ == "__main__":
    sys.exit(main())
