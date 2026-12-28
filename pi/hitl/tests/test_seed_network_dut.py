"""scripts/seed-network-dut.sh: the unit it writes to the rig (with a stand-in ssh)."""

import json
import os
import subprocess
from pathlib import Path

import pytest

SCRIPT = Path(__file__).absolute().parents[1] / "scripts" / "seed-network-dut.sh"
PORT = "/dev/serial/by-path/platform-usb-0:1.4:1.0"


@pytest.fixture
def seed(tmp_path):
    """Run the script against a rig that already has `current` seeded."""
    (tmp_path / "pi/secrets").mkdir(parents=True)
    (tmp_path / "pi/secrets/deploy_key").touch()
    ssh = tmp_path / "ssh"
    # Reads print the file, the last call (mktemp) replaces it.
    ssh.write_text(
        f'#!/bin/sh\ncase "$*" in *mktemp*) cat > {tmp_path}/new;;'
        f" *cat*seeded-units*) cat {tmp_path}/current;; esac\n"
    )
    ssh.chmod(0o755)

    def run(current, *args):
        (tmp_path / "current").write_text(json.dumps(current))
        env = dict(
            os.environ,
            PATH=f"{tmp_path}:{os.environ['PATH']}",
            BUILD_WORKSPACE_DIRECTORY=str(tmp_path),
        )
        r = subprocess.run(["bash", str(SCRIPT), "rig-a", *args], env=env, capture_output=True)
        new = tmp_path / "new"
        return r.returncode, json.loads(new.read_text()) if new.exists() else None

    return run


P4 = ("--name", "p4-c", "--sku", "esp32p4-c6", "--usb-dev", PORT)


def test_station_macs(seed):
    other = {"name": "pi-1", "kind": "network"}
    old = {"name": "p4-c", "kind": "usb", "station_macs": ["b0:a6:04:00:00:09"]}
    code, units = seed([other, old], *P4, "--station-mac", "B0:A6:04:00:00:01", "--cap", "ethernet")
    assert code == 0
    assert units[0] == other
    assert units[1]["station_macs"] == ["b0:a6:04:00:00:01"]
    assert units[1]["capabilities"] == ["ethernet"]


def test_without_station_macs_the_unit_is_as_before(seed):
    code, units = seed([], *P4)
    assert code == 0 and "station_macs" not in units[0]


def test_a_mistyped_mac_changes_nothing(seed):
    assert seed([], *P4, "--station-mac", "b0:a6:04:00:01") == (2, None)
