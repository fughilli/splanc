"""Bluetooth (Improv) joining is how every user starts, so CI keeps exercising it.

Most drivers join with provision.provision_dut, over Bluetooth unless the target's BUILD
env says HITL_JOIN=wire. Moving a target to the cable saves its wait for the rig's AP
lock but takes a Bluetooth join out of every CI run. FLOOR lists the targets that keep
theirs: about 13 joins per full run (18 before five moved, 2026-12), plus those inside
improv_fresh_join and improv_wrong_password. A 1-in-100 join fault then shows about
every 8 runs. Taking a target off the floor makes that slower: replace it with another.
"""

from __future__ import annotations

import re
from pathlib import Path
from unittest import mock

import provision
import pytest

FLOOR = {
    "e2e_netstack": "hitl_e2e.py",
    "fx_bench_groups_netstack": "fx_bench.py",
    "fx_debug_netstack": "hitl_fx_debug.py",
    "improv_e2e": "hitl_improv_e2e.py",
    "improv_fresh_join": "hitl_improv_fresh_join.py",
    "improv_wrong_password": "hitl_improv_wrong_password.py",
    # also gates the free heap DURING a Bluetooth join (PROVISION_HEAP, #1360), which
    # reports nothing after a wired one
    "loaded_tls_netstack": "hitl_loaded_tls.py",
    "map_upload_netstack": "hitl_map_upload.py",
    "p4_eth_runtime": "hitl_p4_eth_runtime.py",
    "preconnect_netstack": "hitl_preconnect.py",
    "tls_churn_netstack": "hitl_tls_churn.py",
    "video_latency_netstack": "hitl_video_latency.py",
    "video_stream_netstack": "hitl_video_stream.py",
}
WIRED = {
    "fx_bench_jit_netstack",
    "fx_bench_netstack",
    "led_capture_jit_netstack",
    "led_capture_netstack",
    "tls_badmac_netstack",
}


def _harness_file(name: str) -> str:
    try:
        from python.runfiles import runfiles as _rf  # Bazel-provided

        r = _rf.Create()
        p = r and r.Rlocation("_main/pi/hitl/harness/" + name)
        if p and Path(p).is_file():
            return Path(p).read_text()
    except ImportError:
        pass
    return (Path(__file__).absolute().parents[1] / "harness" / name).read_text()


def _targets() -> dict[str, str]:
    """{target name: its rule text} of harness/BUILD.bazel."""
    out = {}
    for rule in re.split(r"\n(?=[a-z_]+\()", _harness_file("BUILD.bazel")):
        m = re.search(r'^    name = "([^"]+)"', rule, re.M)
        if m:
            out[m.group(1)] = rule
    return out


def test_only_the_named_targets_join_over_the_cable():
    assert {t for t, rule in _targets().items() if '"HITL_JOIN"' in rule} == WIRED


@pytest.mark.parametrize("target,driver", sorted(FLOOR.items()))
def test_the_floor_still_joins_over_bluetooth(target, driver):
    rules = [r for t, r in _targets().items() if t == target or t.startswith(target + "_")]
    assert rules, f"{target} is gone: put another Bluetooth join in its place"
    assert any(f'"{driver}"' in r for r in rules), target
    # still part of the HITL suite (a py_test tagged hitl, or the hitl_test macro)
    assert all('"hitl"' in r or r.lstrip().startswith("hitl_test(") for r in rules), target
    assert not any("--wire-provision" in r or "--skip-improv" in r for r in rules), target
    assert re.search(r"(?<!wire_)provision_dut\($", _harness_file(driver), re.M) or re.search(
        r"(?<!wire_)provision_dut\(\w", _harness_file(driver)
    ), f"{driver} no longer joins with provision_dut"


class _Res:
    def __init__(self):
        self.cmds = []

    def ssh_serialized(self, cmd, **kw):
        self.cmds.append(cmd)


def test_hitl_join_picks_the_path(monkeypatch):
    with (
        mock.patch.object(provision, "_provision_dut", return_value="ble"),
        mock.patch.object(provision, "wire_provision_dut", return_value="wire"),
    ):
        monkeypatch.delenv("HITL_JOIN", raising=False)
        assert provision.provision_dut(_Res(), "s", "p", 90, 3) == "ble"
        monkeypatch.setenv("HITL_JOIN", "wire")
        res = _Res()
        assert provision.provision_dut(res, "s", "p", 90, 3) == "wire"
    assert len(res.cmds) == 1 and "hitl-monitor --reset" in res.cmds[0]


def test_a_failed_wired_join_resets_and_retries_then_fails(monkeypatch):
    monkeypatch.setenv("HITL_JOIN", "wire")
    err = provision.HarnessError("no ack")
    res = _Res()
    with mock.patch.object(provision, "wire_provision_dut", side_effect=[err, "url"]):
        assert provision.provision_dut(res, "s", "p", 90) == "url"
    assert len(res.cmds) == 2
    with mock.patch.object(provision, "wire_provision_dut", side_effect=[err] * 3):
        with pytest.raises(provision.HarnessError):
            provision.provision_dut(_Res(), "s", "p", 90)
