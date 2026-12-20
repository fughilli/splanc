"""PR-23 — HITL infrastructure validates representative operational flows (the
connectivity preflight). Simulation-level coverage of the harness's reachability
check that every WS flow runs before tunnelling to a just-provisioned DUT.

``Reservation.assert_reachable`` probes the DUT's TCP ports FROM the rig so an
unreachable / foreign-AP board fails fast with an actionable error instead of a
later vague "ws never came up", and — load-bearing for the FUG-89 device-vs-rig
accounting — it distinguishes a DEVICE/connectivity failure (the probe's own
"unreachable" verdict -> ``DutUnreachable``) from RIG trouble (ssh itself failing
or hanging -> ``ReserveError``). This is the connectivity half of the HITL infra
that validates provisioning/flashing/connectivity flows.

This file pins that a passing probe really checked the DUT host and port it will
tunnel to. The device-vs-rig classification itself (probe exit 7 ->
DutUnreachable; any other exit or an ssh hang -> ReserveError) is pinned once, in
test_e2e_phases.py::test_the_reachability_probe_tells_the_rig_from_the_dut.

Pure logic: ssh is stubbed, no network. See hitl_client.assert_reachable (commit
d037ccd6) and harness/e2e_phases.is_infrastructure (DutUnreachable is a device
failure; ReserveError is not).
"""

import pytest
from hitl_client import DutUnreachable, Reservation, ReserveError

pytestmark = pytest.mark.requirements("PR-23")


class _Proc:
    def __init__(self, returncode):
        self.returncode = returncode
        self.stdout = ""
        self.stderr = ""


class _Res(Reservation):
    """A Reservation whose ssh() is a scripted stub: it records the probe command
    and returns a canned result (or raises) instead of touching a rig."""

    def __init__(self, result):
        super().__init__(server="http://hitl-rig-1:8087")
        self._result = result
        self.probes = []

    def ssh(self, remote_cmd, capture=False, timeout=None):
        self.probes.append(remote_cmd)
        if isinstance(self._result, BaseException):
            raise self._result
        return self._result


def test_reachable_dut_passes_and_actually_probes_the_target():
    r = _Res(_Proc(returncode=0))
    r.assert_reachable("10.42.0.9", ports=(443,))
    # Non-vacuous: it issued a probe that names the DUT host and the port it will
    # tunnel to (so a "pass" means it really checked the right target).
    assert r.probes and "10.42.0.9" in r.probes[0] and "443" in r.probes[0]


def test_an_unresolved_mdns_name_is_the_rigs_mdns_not_the_dut():
    # The rig's daemon resolves a seeded .local name host-side; one that arrives here
    # unresolved means the rig's avahi is down (hitl-rig-1, 2026-12-15). That is rig
    # trouble, named as such, never a DutUnreachable ("foreign AP"), and no probe runs.
    r = _Res(_Proc(returncode=7))
    with pytest.raises(ReserveError) as e:
        r.assert_reachable("splanc-max-2.local", ports=(8443,))
    assert not isinstance(e.value, DutUnreachable)
    assert "rig could not resolve DUT name splanc-max-2.local" in str(e.value)
    assert r.probes == []
    # A resolved address still gets the probe (and its DUT verdict).
    with pytest.raises(DutUnreachable):
        r.assert_reachable("192.168.68.70", ports=(8443,))


def _run_probe(tmp_path, tools, ports=(443,)):
    """Run assert_reachable's real probe script under sh with PATH holding only
    `tools` (fake commands that log their argv) plus sh/bash/sleep, and return the
    exit code and the logged calls."""
    import os
    import shutil
    import subprocess

    bindir = tmp_path / "bin"
    bindir.mkdir()
    for name in ("sh", "bash", "sleep"):
        os.symlink(shutil.which(name), bindir / name)
    log = tmp_path / "calls"
    for name, rc in tools.items():
        script = bindir / name
        script.write_text(f'#!/bin/sh\necho "{name} $*" >> {log}\nexit {rc}\n')
        script.chmod(0o755)
    r = _Res(_Proc(returncode=0))
    r.assert_reachable("192.168.2.12", ports=ports)
    env = {"PATH": str(bindir)}
    proc = subprocess.run(["sh", "-c", r.probes[0]], env=env, timeout=60)
    calls = log.read_text().splitlines() if log.exists() else []
    return proc.returncode, calls


def test_the_probe_uses_timeout_where_the_rig_has_it(tmp_path):
    rc, calls = _run_probe(tmp_path, {"timeout": 0, "nc": 0})
    assert rc == 0
    assert calls[0].startswith("timeout ") and "/dev/tcp/192.168.2.12/443" in calls[0]
    assert not any(c.startswith("nc ") for c in calls)


def test_the_probe_falls_back_to_nc_on_a_mac_without_timeout(tmp_path):
    # hitl-rig-mac-2's darwin session has no timeout(1): without the nc fallback
    # every probe failed and a DUT on the bench AP read as "unreachable".
    rc, calls = _run_probe(tmp_path, {"nc": 0})
    assert rc == 0
    assert calls == ["nc -z -G 2 192.168.2.12 443"]


def test_the_probe_still_says_unreachable_when_nothing_answers(tmp_path):
    rc, calls = _run_probe(tmp_path, {"nc": 1})
    assert rc == 7
    assert len(calls) == 3  # every try, every port
