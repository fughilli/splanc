"""LED and UDP test data only goes to private or link-local addresses. `local_target` is the
one check for that: every sender in the harness puts its target through it, and so does every
address a lamp is told to send to. A lamp's 32-bit address with its bytes swapped is a real
address somewhere on the internet."""

from __future__ import annotations

import ipaddress
import re

_NETS = [
    ipaddress.ip_network(n)
    for n in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "169.254.0.0/16", "127.0.0.0/8")
]


def local_target(addr: str | int) -> str:
    """`addr` as text, or ValueError unless it is private, link-local or this machine.

    A number is an address as the lamp's messages carry it: first octet highest. The only names
    accepted are `localhost` and mDNS `.local` ones, which can't lead off the link."""
    if isinstance(addr, str):
        if addr == "localhost" or re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9.-]*\.local\.?", addr):
            return addr
    try:
        ip = ipaddress.IPv4Address(addr)
    except ValueError:
        raise ValueError(f"refused as a target: {addr!r} is not a local IPv4 address") from None
    if not any(ip in net for net in _NETS):
        raise ValueError(f"refused as a target: {ip} is not a private or link-local address")
    return str(ip)
