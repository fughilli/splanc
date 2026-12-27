"""The harness's local tunnel port is ours on both loopback addresses (hitl_client)."""

import socket

import hitl_client as hc
import pytest

v6 = pytest.mark.skipif(not hc._have_ipv6_loopback(), reason="no IPv6 loopback here")


@v6
def test_a_port_taken_on_ipv6_only_is_not_picked(monkeypatch):
    with socket.socket(socket.AF_INET6, socket.SOCK_STREAM) as other:
        other.bind(("::1", 0))
        other.listen()
        taken = other.getsockname()[1]
        real = socket.socket
        offered = []

        class Offer(real):
            """The system offers `taken` first, as it did when a Bazel server held it."""

            def bind(self, addr):
                if addr == ("127.0.0.1", 0) and not offered:
                    offered.append(taken)
                    addr = ("127.0.0.1", taken)
                return super().bind(addr)

        monkeypatch.setattr(hc.socket, "socket", Offer)
        assert hc._free_local_port() != taken
        assert offered == [taken]


def test_each_loopback_address_is_its_own_forward(monkeypatch):
    monkeypatch.setattr(hc, "_have_ipv6_loopback", lambda: True)
    assert hc._loopback_forwards(4000, "10.0.0.2:443") == [
        "-L",
        "127.0.0.1:4000:10.0.0.2:443",
        "-L",
        "[::1]:4000:10.0.0.2:443",
    ]


def test_without_ipv6_only_ipv4_is_forwarded(monkeypatch):
    monkeypatch.setattr(hc, "_have_ipv6_loopback", lambda: False)
    assert hc._loopback_forwards(4000, "h:1") == ["-L", "127.0.0.1:4000:h:1"]
