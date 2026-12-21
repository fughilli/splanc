"""Pure logic of hitl_p4_eth_runtime (Ethernet enabled at runtime on a P4 + C6 board, the
link to the C6 held): the wss replies, the console, the verdict. Unit-tested in
//pi/hitl/tests (test_p4_eth_runtime_core.py).

The regression it guards (#1213): enabling Ethernet ran its bring-up on the P4's loop task,
the P4 then judged the C6 front end silent and reopened the SDIO link against a C6 that
kept running, which never recovered: set_ethernet_config unanswered, then
player_unavailable for a minute and more, "reopening the link" every few seconds.
"""

from __future__ import annotations

import re
import struct
from dataclasses import dataclass, field

# The board's Ethernet (Waveshare ESP32-P4 + C6 + RJ45: IP101 at an auto-found address,
# MDC 31, MDIO 52, PHY reset 51, the 50 MHz clock in on GPIO50), as a DHCP client.
ETH_DHCP = {
    "enabled": True,
    "phy": "ip101",
    "phyAddr": -1,
    "mdcGpio": 31,
    "mdioGpio": 52,
    "phyResetGpio": 51,
}
ETH_OFF = {**ETH_DHCP, "enabled": False}

RELINK_RE = re.compile(r"\[link\] front end silent for \d+ ms.*reopening the link")
PANIC_RE = re.compile(r"Guru Meditation Error|abort\(\) was called|Stack protection fault")
BRINGUP_RE = re.compile(r"\[eth\] bring-up took (\d+) ms")

# The P4 prints the C6's identity once the front end has said HELLO:
#   [player] identity from the front end: B0:A6:04:98:68:86 "Led Widget D222C9"
# That is the C6's base MAC; it advertises Improv from the matching BLE static random
# address (the top two bits set: B0:… -> F0:…).
_FE_IDENTITY_RE = re.compile(
    r"identity from the front end:\s+([0-9A-Fa-f]{2}(?::[0-9A-Fa-f]{2}){5})"
)


def ble_address(log: str) -> str | None:
    m = _FE_IDENTITY_RE.findall(log or "")
    if not m:
        return None
    octets = m[-1].lower().split(":")
    octets[0] = f"{int(octets[0], 16) | 0xC0:02x}"
    return ":".join(octets)


def ip4(n: int) -> str:
    """A wire IPv4 (octets big-endian in a u32, as EthernetState carries it) as text."""
    return ".".join(str(b) for b in struct.pack(">I", int(n) & 0xFFFFFFFF))


@dataclass
class Step:
    """One request on the held session and what came back."""

    name: str
    kind: str  # "ok" (an ethernet_state), "unavailable", "error", "no_reply"
    ms: float = 0.0
    link_up: bool = False
    ip: int = 0
    error: str = ""
    detail: str = ""


def classify(name: str, reply: dict | None, ms: float) -> Step:
    """A decoded server message (proto_wire flat dict), or None for no reply in time."""
    if reply is None:
        return Step(name, "no_reply", ms)
    if reply.get("type") == "ethernet_state":
        return Step(
            name,
            "ok",
            ms,
            link_up=bool(reply.get("linkUp")),
            ip=int(reply.get("ip") or 0),
            error=str(reply.get("error") or ""),
        )
    if reply.get("type") == "error":
        code = str(reply.get("code") or reply.get("error") or "")
        kind = "unavailable" if "player_unavailable" in code else "error"
        return Step(name, kind, ms, detail=f"{code}: {reply.get('message', '')}")
    return Step(name, "error", ms, detail=f"unexpected {reply.get('type')!r}")


@dataclass
class Verdict:
    status: str  # "PASS" / "FAIL"
    reasons: list[str] = field(default_factory=list)
    eth_ip: str = ""
    lan_probe: str = "-"
    relinks: int = 0
    bringup_ms: list[int] = field(default_factory=list)

    def line(self) -> str:
        why = "; ".join(self.reasons) or "-"
        return (
            f"RESULT p4_eth_runtime verdict={self.status} eth_ip={self.eth_ip or '-'} "
            f"lan_probe={self.lan_probe} "
            f"relinks={self.relinks} bringup_ms={self.bringup_ms} why={why}"
        )


def verdict(steps: list[Step], console: str, eth_reachable: bool | None = None) -> Verdict:
    """PASS only when every request on the held session was answered with an
    ethernet_state (never player_unavailable, an error or silence), Ethernet reached a link
    and a DHCP address after the runtime enable (a lease is a two-way exchange with the
    LAN's DHCP server, so it proves the wire works), and the P4 never reopened its link to
    the C6 nor panicked.

    `eth_reachable` (a TCP connect from the reservation container) is reported, not gated:
    the rigs forward container traffic to their AP only, not to the LAN the board's
    Ethernet is on, so from there the address is expected to be silent."""
    v = Verdict("PASS")
    for s in steps:
        if s.kind != "ok":
            v.reasons.append(f"{s.name}: {s.kind} {s.detail}".rstrip())
        elif s.error:
            v.reasons.append(f"{s.name}: Ethernet error {s.error!r}")
    after = [s for s in steps if s.name.startswith("after-")]
    up = next((s for s in after if s.kind == "ok" and s.link_up and s.ip), None)
    if up is None:
        v.reasons.append("Ethernet never reached a link and an address after the enable")
    else:
        v.eth_ip = ip4(up.ip)
    v.relinks = len(RELINK_RE.findall(console or ""))
    if v.relinks:
        v.reasons.append(f"the P4 reopened its link to the C6 {v.relinks}x")
    if PANIC_RE.search(console or ""):
        v.reasons.append("a panic on the P4's console")
    v.bringup_ms = [int(m) for m in BRINGUP_RE.findall(console or "")]
    v.lan_probe = {True: "answered", False: "silent", None: "-"}[eth_reachable]
    if v.reasons:
        v.status = "FAIL"
    return v
