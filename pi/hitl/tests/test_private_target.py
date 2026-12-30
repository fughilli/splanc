"""private_target: test data never leaves the local network."""

from __future__ import annotations

import glob
import ipaddress
import os
import re

import private_target
import pytest
from private_target import local_target

HARNESS = os.path.dirname(os.path.abspath(private_target.__file__))

# Scripts that run on the rig with the target as an argument -> who checks it before.
CHECKED_BY = {
    "ctrl_budget_probe.py": ("hitl_ctrl_budget.py", "hitl_live_latency.py"),
    "rig_ping.py": ("hitl_relay_churn.py",),
    "wss_video_latency.py": ("hitl_video_latency.py",),
}
NO_SENDER = {"pyrite_backend.py"}  # looks for a free port on this machine


@pytest.mark.parametrize(
    "addr", ["10.42.0.9", "172.16.0.1", "172.31.255.1", "192.168.68.57", "169.254.3.4", "127.0.0.1"]
)
def test_local_addresses_pass_as_text_and_as_the_lamps_number(addr: str) -> None:
    assert local_target(addr) == addr
    assert local_target(int(ipaddress.IPv4Address(addr))) == addr


@pytest.mark.parametrize("name", ["localhost", "pi-player.local", "Lamp.local."])
def test_names_that_stay_on_the_link_pass(name: str) -> None:
    assert local_target(name) == name


def test_a_byte_swapped_lamp_address_is_refused() -> None:
    swapped = int.from_bytes(ipaddress.IPv4Address("192.168.68.57").packed, "little")
    assert str(ipaddress.IPv4Address(swapped)) == "57.68.168.192"
    for bad in (swapped, "57.68.168.192"):
        with pytest.raises(ValueError, match="57.68.168.192"):
            local_target(bad)


@pytest.mark.parametrize(
    "addr",
    ["8.8.8.8", "172.32.0.1", "172.15.0.1", "100.64.0.9", "0.0.0.0", "255.255.255.255"]
    + ["224.0.0.251", "192.0.2.1", 0, -1, 2**32, "", ".local", "example.com", "::1", "10.1"]
    + ["x;reboot .local", "10.0.0.1 -x", "a.local\n"],
)
def test_everything_else_is_refused(addr: str | int) -> None:
    with pytest.raises(ValueError):
        local_target(addr)


def _source(name: str) -> str:
    with open(os.path.join(HARNESS, name), encoding="utf-8") as f:
        return f.read()


def test_every_udp_sender_checks_its_target() -> None:
    names = [os.path.relpath(p, HARNESS) for p in glob.glob(f"{HARNESS}/**/*.py", recursive=True)]
    senders = {n for n in names if "SOCK_DGRAM" in _source(n)} - NO_SENDER
    assert "hitl_live_latency.py" in senders and set(CHECKED_BY) <= senders  # the scan works
    for n in sorted(senders):
        for checker in CHECKED_BY.get(n, (n,)):
            assert "local_target(" in _source(checker), f"{checker}: {n}'s target is not checked"


def test_every_network_output_checks_its_target() -> None:
    names = [os.path.relpath(p, HARNESS) for p in glob.glob(f"{HARNESS}/**/*.py", recursive=True)]
    setters = [n for n in names if re.search(r'"set_network_output"', _source(n))]
    assert setters
    for n in setters:
        assert "local_target(" in _source(n), f"{n}: tells a lamp where to send, unchecked"
